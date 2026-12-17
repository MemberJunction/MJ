/**
 * Findings 62 and 70 (D55): a direct edit, create or delete of `MJ: Query SQLs` / `MJ: Query
 * Parameters` records the parent query's stored pre-edit fingerprint BEFORE the child change is
 * written, when the parent is `Approved` with no fingerprint on record, so the edited query
 * evaluates `Stale`. When that recording is needed and cannot be done, or cannot be told, the child
 * save or delete is refused and nothing is written.
 *
 * The real recording (`RecordParentFingerprintsBeforeChildEditAsync`) runs here; only the parent
 * query object and the database are stand-ins.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BaseEntityResult, EntityInfo, UserInfo, type EntitySaveOptions, type RunViewParams } from '@memberjunction/core';
import {
    ApprovalStateOf,
    ComputeQueryFingerprintAsync,
    MarkFingerprintRecordedAfterApproval,
    type MJQueryParameterEntity,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';

const { db, eventLog } = vi.hoisted(() => ({
    db: {
        queryStatus: 'Approved' as string,
        querySQL: 'SELECT 1',
        queryUsesTemplate: false,
        queryExternalDataSourceID: null as string | null,
        queryApprovedFingerprint: null as string | null,
        queryDefinitionFingerprint: null as string | null,
        querySQLs: [] as Array<{ ID: string; QueryID: string; SQLDialectID: string; SQL: string }>,
        queryParameters: [] as Array<{
            ID: string;
            QueryID: string;
            Name: string;
            Type: MJQueryParameterEntity['Type'];
            IsRequired: boolean;
            ValidationFilters: string | null;
            IsServerSet: boolean;
        }>,
        saveInProgress: false,
        // Failure switches, one per refusal branch.
        providerUsable: true,
        failQueryStatusRead: false,
        narrowQueryStatusRead: false,
        failParentLoad: false,
        failRecordWrite: false,
        narrowChildRead: false,
        // What the recording read, and as whom.
        queryStatusReads: [] as Array<{ Filter: string; UserID: string | undefined }>,
        childReadUserIDs: [] as Array<string | undefined>,
    },
    eventLog: [] as string[],
}));

async function currentQueryFingerprint(): Promise<string> {
    return ComputeQueryFingerprintAsync(
        { SQL: db.querySQL, UsesTemplate: db.queryUsesTemplate, ExternalDataSourceID: db.queryExternalDataSourceID },
        { SQLs: db.querySQLs, Parameters: db.queryParameters },
    );
}

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return { ...actual, RegisterClass: () => <T>(target: T) => target };
});

vi.mock('../custom/MJQueryEntityServer.server', async () => {
    // The real call-chain marker (Finding 74): only work inside RunAsQueryParentSave sees a save in progress.
    const chain = await vi.importActual<typeof import('../custom/queryParentSaveChain')>('../custom/queryParentSaveChain');
    /** The parent query: loads from `db`, and records its fingerprint the way the server class does. */
    class MockMJQueryEntityServer {
        public ID = 'q-parent-1';
        public LatestResult: { Success: boolean; CompleteMessage: string } | null = null;

        public static IsSaveInProgress(queryID: string): boolean {
            return db.saveInProgress || chain.IsQueryParentSaveInChain(queryID);
        }

        public async Load(id: string): Promise<boolean> {
            this.ID = id;
            return !db.failParentLoad;
        }

        public async RecordMissingApprovedFingerprintAsync(): Promise<boolean> {
            if (db.failRecordWrite) {
                this.LatestResult = { Success: false, CompleteMessage: 'write failed' };
                return false;
            }
            if (db.queryStatus !== 'Approved' || db.queryApprovedFingerprint) {
                return false;
            }
            db.queryApprovedFingerprint = MarkFingerprintRecordedAfterApproval(await currentQueryFingerprint());
            eventLog.push(`record-parent-fp:${db.queryApprovedFingerprint}`);
            return true;
        }

        public async RestampDefinitionFingerprintAsync(): Promise<void> {
            db.queryDefinitionFingerprint = await currentQueryFingerprint();
            eventLog.push('restamp-def');
        }
    }
    return { MJQueryEntityServer: MockMJQueryEntityServer };
});

vi.mock('@memberjunction/core-entities', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core-entities')>();

    /** The database as the child rows and the recording read it. */
    const runView = async (params: RunViewParams, user?: UserInfo) => {
        if (params.EntityName === 'MJ: Queries') {
            db.queryStatusReads.push({ Filter: params.ExtraFilter ?? '', UserID: user?.ID });
            if (db.failQueryStatusRead) {
                return { Success: false, Results: [], ErrorMessage: 'status read failed' };
            }
            const row = db.narrowQueryStatusRead
                ? { Status: db.queryStatus }
                : { Status: db.queryStatus, ApprovedFingerprint: db.queryApprovedFingerprint };
            return { Success: true, Results: [row], ErrorMessage: '' };
        }
        db.childReadUserIDs.push(user?.ID);
        if (params.EntityName === 'MJ: Query SQLs') {
            return {
                Success: true,
                Results: db.querySQLs.filter((r) => !params.ExtraFilter || params.ExtraFilter.includes(r.ID)),
                ErrorMessage: '',
            };
        }
        if (params.EntityName === 'MJ: Query Parameters') {
            const rows = db.queryParameters.filter((r) => !params.ExtraFilter || params.ExtraFilter.includes(r.ID));
            // Field security drops a denied column from the row without saying so.
            const narrowed = db.narrowChildRead
                ? rows.map(({ IsRequired: _dropped, ...rest }) => rest)
                : rows;
            return { Success: true, Results: narrowed, ErrorMessage: '' };
        }
        return { Success: true, Results: [], ErrorMessage: '' };
    };

    class StubChildBase {
        public ID = 'child-1';
        public QueryID = 'q-parent-1';
        public IsSaved = true;
        public ContextCurrentUser: UserInfo | undefined = undefined;
        public readonly Results: BaseEntityResult[] = [];
        public get LatestResult(): BaseEntityResult | undefined {
            return this.Results[this.Results.length - 1];
        }
        public RegisterResultHistoryEntry(result: BaseEntityResult): void {
            this.Results.push(result);
        }
        public get PrimaryKey() {
            return { ToWhereClause: () => `ID='${this.ID}'`, ToString: () => `ID=${this.ID}` };
        }
        public get ProviderToUse() {
            const getEntityObject = async () => new MJQueryEntityServer(new EntityInfo(), null);
            return db.providerUsable ? { RunView: runView, GetEntityObject: getEntityObject } : { GetEntityObject: getEntityObject };
        }
        public get RunViewProviderToUse() {
            return { RunView: runView };
        }
        public async Save(_options?: EntitySaveOptions): Promise<boolean> {
            eventLog.push('child-save');
            return true;
        }
        public async Delete(): Promise<boolean> {
            eventLog.push('child-delete');
            return true;
        }
    }

    class StubQuerySQL extends StubChildBase {
        public SQLDialectID = 'dialect-pg';
        public SQL = 'SELECT 1';
        public override async Save(options?: EntitySaveOptions): Promise<boolean> {
            const idx = db.querySQLs.findIndex((r) => r.ID === this.ID);
            const row = { ID: this.ID, QueryID: this.QueryID, SQLDialectID: this.SQLDialectID, SQL: this.SQL };
            if (idx >= 0) db.querySQLs[idx] = row;
            else db.querySQLs.push(row);
            return super.Save(options);
        }
        public override async Delete(): Promise<boolean> {
            db.querySQLs = db.querySQLs.filter((r) => r.ID !== this.ID);
            return super.Delete();
        }
    }

    class StubQueryParameter extends StubChildBase {
        public Name = 'Region';
        public Type: MJQueryParameterEntity['Type'] = 'string';
        public IsRequired = false;
        public ValidationFilters: string | null = null;
        public IsServerSet = false;
        public Description: string | null = null;
        public override async Save(options?: EntitySaveOptions): Promise<boolean> {
            const idx = db.queryParameters.findIndex((r) => r.ID === this.ID);
            const row = {
                ID: this.ID,
                QueryID: this.QueryID,
                Name: this.Name,
                Type: this.Type,
                IsRequired: this.IsRequired,
                ValidationFilters: this.ValidationFilters,
                IsServerSet: this.IsServerSet,
            };
            if (idx >= 0) db.queryParameters[idx] = row;
            else db.queryParameters.push(row);
            return super.Save(options);
        }
        public override async Delete(): Promise<boolean> {
            db.queryParameters = db.queryParameters.filter((r) => r.ID !== this.ID);
            return super.Delete();
        }
    }

    return {
        ...actual,
        MJQuerySQLEntity: StubQuerySQL,
        MJQueryParameterEntity: StubQueryParameter,
        QueryEngine: {
            Instance: {
                Loaded: true,
                SQLDialects: [],
                Config: vi.fn(async () => true),
            },
        },
    };
});

import { MJQueryEntityServer } from '../custom/MJQueryEntityServer.server';
import { MJQuerySQLEntityServer } from '../custom/MJQuerySQLEntityServer.server';
import { MJQueryParameterEntityServer } from '../custom/MJQueryParameterEntityServer.server';
import { RunAsMetadataPush } from '../custom/seededMetadataPush';
import { IsQueryParentSaveInChain, RunAsQueryParentSave } from '../custom/queryParentSaveChain';

const systemUser = new UserInfo(null, { ID: 'sys-1', Name: 'Sys', Email: 'sys@example.com', Type: 'Owner' });
const editor = new UserInfo(null, { ID: 'editor-1', Name: 'Editor', Email: 'editor@example.com', Type: 'User' });
const dummyEntityInfo = new EntityInfo();

/** The stored parameter `param-1`, as an ordinary user editing it. */
function storedParameter(): MJQueryParameterEntityServer {
    const param = new MJQueryParameterEntityServer(dummyEntityInfo, null);
    param.ID = 'param-1';
    param.QueryID = 'q-parent-1';
    param.Name = 'Region';
    param.Type = 'string';
    param.IsRequired = false;
    param.ValidationFilters = null;
    param.IsServerSet = false;
    param.IsSaved = true;
    param.ContextCurrentUser = editor;
    return param;
}

beforeEach(() => {
    eventLog.length = 0;
    db.queryStatus = 'Approved';
    db.querySQL = 'SELECT 1';
    db.queryUsesTemplate = false;
    db.queryExternalDataSourceID = null;
    db.queryApprovedFingerprint = null;
    db.queryDefinitionFingerprint = null;
    db.querySQLs = [{ ID: 'sql-1', QueryID: 'q-parent-1', SQLDialectID: 'dialect-pg', SQL: 'SELECT 1 /* v1 */' }];
    db.queryParameters = [
        { ID: 'param-1', QueryID: 'q-parent-1', Name: 'Region', Type: 'string', IsRequired: false, ValidationFilters: null, IsServerSet: false },
    ];
    db.saveInProgress = false;
    db.providerUsable = true;
    db.failQueryStatusRead = false;
    db.narrowQueryStatusRead = false;
    db.failParentLoad = false;
    db.failRecordWrite = false;
    db.narrowChildRead = false;
    db.queryStatusReads = [];
    db.childReadUserIDs = [];
    vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(systemUser);
});

afterEach(() => {
    vi.restoreAllMocks();
});

describe('Finding 62: query child row edits record the pre-edit parent fingerprint first', () => {
    it('MJQuerySQLEntityServer records the pre-edit parent fingerprint before writing edited dialect SQL, so the parent evaluates Stale', async () => {
        const preEditFp = await currentQueryFingerprint();

        const row = new MJQuerySQLEntityServer(dummyEntityInfo, null);
        row.ID = 'sql-1';
        row.QueryID = 'q-parent-1';
        row.SQLDialectID = 'dialect-pg';
        row.SQL = 'SELECT 2 /* edited */';
        row.IsSaved = true;
        row.ContextCurrentUser = editor;
        expect(await row.Save()).toBe(true);

        expect(eventLog[0]).toBe(`record-parent-fp:${MarkFingerprintRecordedAfterApproval(preEditFp)}`);
        expect(eventLog[1]).toBe('child-save');
        expect(ApprovalStateOf({ Status: 'Approved', ApprovedFingerprint: db.queryApprovedFingerprint }, await currentQueryFingerprint())).toBe('Stale');
    });

    it('MJQueryParameterEntityServer records the pre-edit parent fingerprint before updating IsServerSet / IsRequired or deleting a parameter', async () => {
        const preEditFp = await currentQueryFingerprint();

        const param = storedParameter();
        param.IsRequired = true;
        param.IsServerSet = true;
        expect(await param.Save()).toBe(true);

        expect(eventLog[0]).toBe(`record-parent-fp:${MarkFingerprintRecordedAfterApproval(preEditFp)}`);
        expect(eventLog[1]).toBe('child-save');
        expect(ApprovalStateOf({ Status: 'Approved', ApprovedFingerprint: db.queryApprovedFingerprint }, await currentQueryFingerprint())).toBe('Stale');

        // Delete on a parent with no fingerprint again records the pre-delete fingerprint first.
        db.queryApprovedFingerprint = null;
        eventLog.length = 0;
        const preDeleteFp = await currentQueryFingerprint();
        expect(await param.Delete()).toBe(true);
        expect(eventLog[0]).toBe(`record-parent-fp:${MarkFingerprintRecordedAfterApproval(preDeleteFp)}`);
        expect(eventLog[1]).toBe('child-delete');
    });

    it('records for a new parameter row added to an approved query', async () => {
        const param = new MJQueryParameterEntityServer(dummyEntityInfo, null);
        param.ID = 'param-new';
        param.QueryID = 'q-parent-1';
        param.Name = 'Year';
        param.IsSaved = false;
        param.ContextCurrentUser = editor;
        expect(await param.Save()).toBe(true);
        expect(eventLog[0]).toMatch(/^record-parent-fp:/);
        expect(eventLog[1]).toBe('child-save');
    });

    it('skips recording when only non-contract fields (Description) change', async () => {
        const param = storedParameter();
        param.Description = 'Updated documentation';
        expect(await param.Save()).toBe(true);
        expect(db.queryApprovedFingerprint).toBeNull();
        expect(eventLog[0]).toBe('child-save');
    });

    it('writes nothing to the parent when it is not Approved, or already has a fingerprint', async () => {
        db.queryStatus = 'Pending';
        const param = storedParameter();
        param.IsRequired = true;
        expect(await param.Save()).toBe(true);
        expect(eventLog).toEqual(['child-save']);

        db.queryStatus = 'Approved';
        db.queryApprovedFingerprint = 'fp-on-record';
        eventLog.length = 0;
        param.IsRequired = false;
        expect(await param.Save()).toBe(true);
        expect(db.queryApprovedFingerprint).toBe('fp-on-record');
        expect(eventLog).toEqual(['child-save']);
    });
});

describe('Finding 70: a child edit is refused when the parent fingerprint was needed and not recorded', () => {
    /** Saves an IsRequired edit as an ordinary user and returns the result; asserts nothing was written. */
    async function expectParameterEditRefused(reason: RegExp): Promise<void> {
        const param = storedParameter();
        param.IsRequired = true;
        expect(await param.Save()).toBe(false);
        expect(eventLog).not.toContain('child-save');
        expect(db.queryParameters[0].IsRequired).toBe(false);
        expect(param.LatestResult?.Success).toBe(false);
        expect(param.LatestResult?.Message).toMatch(/refused and nothing was written/);
        expect(param.LatestResult?.Message).toMatch(reason);
    }

    it('reads the parent approval and the stored child row as the system user, not the editor', async () => {
        const param = storedParameter();
        param.IsRequired = true;
        expect(await param.Save()).toBe(true);
        expect(db.queryStatusReads.length).toBeGreaterThanOrEqual(2); // before recording, and the re-read after
        expect(db.queryStatusReads.every((r) => r.UserID === systemUser.ID)).toBe(true);
        expect(db.childReadUserIDs).toEqual([systemUser.ID]);
    });

    it('refuses when the provider cannot read the parent query', async () => {
        db.providerUsable = false;
        await expectParameterEditRefused(/provider cannot read the parent query/);
    });

    it('refuses when there is no user to read the parent query as', async () => {
        vi.mocked(UserCache.Instance.GetSystemUser).mockRestore();
        const param = storedParameter();
        param.ContextCurrentUser = undefined;
        param.IsRequired = true;
        expect(await param.Save()).toBe(false);
        expect(eventLog).not.toContain('child-save');
        expect(param.LatestResult?.Message).toMatch(/refused and nothing was written/);
        expect(param.LatestResult?.Message).toMatch(/no user to read the parent query as/);
    });

    it('refuses when the parent status read fails', async () => {
        db.failQueryStatusRead = true;
        await expectParameterEditRefused(/stored approval of query q-parent-1 could not be read: status read failed/);
    });

    it('refuses when the parent approval columns come back narrowed (a denied ApprovedFingerprint is not "none on record")', async () => {
        db.narrowQueryStatusRead = true;
        await expectParameterEditRefused(/column\(s\) ApprovedFingerprint were not returned/);
    });

    it('refuses when the parent query cannot be loaded to record it', async () => {
        db.failParentLoad = true;
        await expectParameterEditRefused(/query q-parent-1 could not be loaded to record its fingerprint/);
    });

    it('refuses when the recording write fails, checked by re-reading the stored parent', async () => {
        db.failRecordWrite = true;
        await expectParameterEditRefused(/fingerprint of query q-parent-1 is still not on record after recording it: write failed/);
        expect(db.queryApprovedFingerprint).toBeNull();
    });

    it('refuses when the stored child row cannot be read in full (a denied column cannot be compared)', async () => {
        db.narrowChildRead = true;
        await expectParameterEditRefused(/stored query parameter row param-1 could not be read/);
    });

    it('refuses a dialect save when recording fails', async () => {
        db.failQueryStatusRead = true;
        const row = new MJQuerySQLEntityServer(dummyEntityInfo, null);
        row.ID = 'sql-1';
        row.QueryID = 'q-parent-1';
        row.SQLDialectID = 'dialect-pg';
        row.SQL = 'SELECT 2 /* edited */';
        row.IsSaved = true;
        row.ContextCurrentUser = editor;
        expect(await row.Save()).toBe(false);
        expect(eventLog).not.toContain('child-save');
        expect(db.querySQLs[0].SQL).toBe('SELECT 1 /* v1 */');
        expect(row.LatestResult?.Message).toMatch(/refused and nothing was written/);
    });

    it('refuses a parameter delete and a dialect delete when recording fails', async () => {
        db.failQueryStatusRead = true;
        const param = storedParameter();
        expect(await param.Delete()).toBe(false);
        expect(param.LatestResult?.Type).toBe('delete');
        expect(param.LatestResult?.Message).toMatch(/status read failed/);

        const row = new MJQuerySQLEntityServer(dummyEntityInfo, null);
        row.ID = 'sql-1';
        row.QueryID = 'q-parent-1';
        row.IsSaved = true;
        row.ContextCurrentUser = editor;
        expect(await row.Delete()).toBe(false);
        expect(eventLog).not.toContain('child-delete');
        expect(db.queryParameters).toHaveLength(1);
        expect(db.querySQLs).toHaveLength(1);
    });

    it('a delete records the parent of the STORED row, not a QueryID set on the object', async () => {
        const param = storedParameter();
        param.QueryID = 'q-somewhere-else';
        expect(await param.Delete()).toBe(true);
        expect(db.queryStatusReads[0].Filter).toContain('q-parent-1');
        expect(eventLog[0]).toMatch(/^record-parent-fp:/);
    });

    it('needs no recording, and so refuses nothing, for a row the parent query\'s own save writes (stored and new parent both in that save)', async () => {
        db.failQueryStatusRead = true;
        const param = storedParameter();
        param.IsRequired = true;
        expect(await RunAsQueryParentSave('q-parent-1', () => param.Save())).toBe(true);
        expect(db.queryStatusReads).toHaveLength(0);
        // The stored row is read even then (Finding 74): which parent it belonged to never comes from the object.
        expect(db.childReadUserIDs).toEqual([systemUser.ID]);
    });
});

describe('Finding 74: the parent-save marker rides the save\'s own call chain and never trusts the object\'s QueryID', () => {
    /** A parent save held open (a held promise, not a timer) until `release` is called. */
    function holdParentSave(queryID: string): { release: () => void; done: Promise<boolean> } {
        let release!: () => void;
        const held = new Promise<void>((resolve) => { release = resolve; });
        const done = RunAsQueryParentSave(queryID, async () => {
            await held;
            return IsQueryParentSaveInChain(queryID);
        });
        return { release, done };
    }

    it('another request\'s parameter edit, made while the same query is being saved, records the parent first', async () => {
        const parentSave = holdParentSave('q-parent-1');
        // Request 2, outside the parent save's call chain, while that save is held open.
        expect(IsQueryParentSaveInChain('q-parent-1')).toBe(false);
        const param = storedParameter();
        param.IsRequired = true;
        expect(await param.Save()).toBe(true);
        expect(eventLog[0]).toMatch(/^record-parent-fp:/);
        expect(eventLog.indexOf('child-save')).toBeGreaterThan(0);
        expect(ApprovalStateOf({ Status: 'Approved', ApprovedFingerprint: db.queryApprovedFingerprint }, await currentQueryFingerprint())).toBe('Stale');
        parentSave.release();
        // The held save itself saw its own marker the whole time.
        expect(await parentSave.done).toBe(true);
    });

    it('another request\'s dialect delete, made while the same query is being saved, records the parent first', async () => {
        const parentSave = holdParentSave('q-parent-1');
        const sqlRow = new MJQuerySQLEntityServer(dummyEntityInfo, null);
        sqlRow.ID = 'sql-1';
        sqlRow.QueryID = 'q-parent-1';
        sqlRow.ContextCurrentUser = editor;
        expect(await sqlRow.Delete()).toBe(true);
        expect(eventLog[0]).toMatch(/^record-parent-fp:/);
        parentSave.release();
        await parentSave.done;
    });

    it('a row moved INTO a query being saved still records the query it came from (the stored QueryID)', async () => {
        const param = storedParameter();
        param.QueryID = 'q-other';
        expect(await RunAsQueryParentSave('q-other', () => param.Save())).toBe(true);
        expect(db.queryStatusReads.some((r) => r.Filter.includes('q-parent-1'))).toBe(true);
        expect(db.queryStatusReads.some((r) => r.Filter.includes('q-other'))).toBe(false);
        expect(eventLog[0]).toMatch(/^record-parent-fp:/);
    });

    it('a delete whose object names a query being saved still records the stored row\'s query', async () => {
        const param = storedParameter();
        param.QueryID = 'q-other';
        expect(await RunAsQueryParentSave('q-other', () => param.Delete())).toBe(true);
        expect(db.queryStatusReads.some((r) => r.Filter.includes('q-parent-1'))).toBe(true);
        expect(eventLog[0]).toMatch(/^record-parent-fp:/);
    });
});

describe('Seeded metadata push (D55 ruling): pushed child rows are seeded content, not edits', () => {
    it('inside RunAsMetadataPush a parameter edit records nothing and is never refused, even when the parent read would fail', async () => {
        const param = storedParameter();
        param.IsRequired = true;
        expect(await RunAsMetadataPush(() => param.Save())).toBe(true);
        expect(db.queryApprovedFingerprint).toBeNull();
        expect(db.queryStatusReads).toHaveLength(0);
        expect(eventLog[0]).toBe('child-save');

        db.failQueryStatusRead = true;
        eventLog.length = 0;
        param.IsRequired = false;
        expect(await RunAsMetadataPush(() => param.Save())).toBe(true);
        expect(eventLog[0]).toBe('child-save');
    });

    it('inside RunAsMetadataPush dialect saves and deletes record nothing', async () => {
        const row = new MJQuerySQLEntityServer(dummyEntityInfo, null);
        row.ID = 'sql-1';
        row.QueryID = 'q-parent-1';
        row.SQLDialectID = 'dialect-pg';
        row.SQL = 'SELECT 2 /* pushed */';
        row.IsSaved = true;
        expect(await RunAsMetadataPush(() => row.Save())).toBe(true);
        expect(await RunAsMetadataPush(() => storedParameter().Delete())).toBe(true);
        expect(db.queryApprovedFingerprint).toBeNull();
        expect(db.queryStatusReads).toHaveLength(0);
        expect(eventLog).toEqual(['child-save', 'child-delete']);
    });

    it('the same edit outside the push records the parent first (the scope, not the user, decides)', async () => {
        const param = storedParameter();
        param.IsRequired = true;
        expect(await param.Save()).toBe(true);
        expect(eventLog[0]).toMatch(/^record-parent-fp:/);
    });
});
