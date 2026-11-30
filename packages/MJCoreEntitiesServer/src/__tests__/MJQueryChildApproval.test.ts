/**
 * Finding 62 (D55): direct edits/creates/deletes on `MJ: Query SQLs` and `MJ: Query Parameters`
 * record the parent query's pre-write stored definition fingerprint BEFORE writing the child change
 * when the parent is `Approved` with no fingerprint on record, causing subsequent evaluation to
 * report `Stale`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EntityInfo, UserInfo, type EntitySaveOptions, type RunViewParams } from '@memberjunction/core';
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
    },
    eventLog: [] as string[],
}));

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return { ...actual, RegisterClass: () => <T>(target: T) => target };
});

vi.mock('../custom/MJQueryEntityServer.server', () => {
    class MockMJQueryEntityServer {
        public ID = 'q-parent-1';
        public Status = db.queryStatus;
        public SQL = db.querySQL;
        public UsesTemplate = db.queryUsesTemplate;
        public ExternalDataSourceID = db.queryExternalDataSourceID;
        public ApprovedFingerprint = db.queryApprovedFingerprint;
        public DefinitionFingerprint = db.queryDefinitionFingerprint;

        public static IsSaveInProgress(): boolean {
            return db.saveInProgress;
        }

        public static async RecordMissingApprovedFingerprintIfNeededAsync(
            queryIDs: ReadonlyArray<string | null | undefined>,
        ): Promise<void> {
            if (db.saveInProgress) {
                return;
            }
            const hasTarget = queryIDs.some((id) => Boolean(id && id.trim()));
            if (!hasTarget || db.queryStatus !== 'Approved' || db.queryApprovedFingerprint) {
                return;
            }
            const fp = await ComputeQueryFingerprintAsync(
                { SQL: db.querySQL, UsesTemplate: db.queryUsesTemplate, ExternalDataSourceID: db.queryExternalDataSourceID },
                { SQLs: db.querySQLs, Parameters: db.queryParameters },
            );
            db.queryApprovedFingerprint = MarkFingerprintRecordedAfterApproval(fp);
            eventLog.push(`record-parent-fp:${db.queryApprovedFingerprint}`);
        }

        public async Load(id: string): Promise<boolean> {
            this.ID = id;
            this.Status = db.queryStatus;
            this.SQL = db.querySQL;
            this.UsesTemplate = db.queryUsesTemplate;
            this.ExternalDataSourceID = db.queryExternalDataSourceID;
            this.ApprovedFingerprint = db.queryApprovedFingerprint;
            return true;
        }

        public async RestampDefinitionFingerprintAsync(): Promise<void> {
            db.queryDefinitionFingerprint = await ComputeQueryFingerprintAsync(
                { SQL: db.querySQL, UsesTemplate: db.queryUsesTemplate, ExternalDataSourceID: db.queryExternalDataSourceID },
                { SQLs: db.querySQLs, Parameters: db.queryParameters },
            );
            eventLog.push(`restamp-def:${db.queryDefinitionFingerprint}`);
        }
    }
    return { MJQueryEntityServer: MockMJQueryEntityServer };
});

vi.mock('@memberjunction/core-entities', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core-entities')>();

    class StubChildBase {
        public ID = 'child-1';
        public QueryID = 'q-parent-1';
        public IsSaved = true;
        public ContextCurrentUser: UserInfo | undefined = undefined;
        public get PrimaryKey() {
            return { ToWhereClause: () => `ID='${this.ID}'`, ToString: () => `ID=${this.ID}` };
        }
        public get ProviderToUse() {
            return {
                GetEntityObject: async () => new MJQueryEntityServer(new EntityInfo(), null),
            };
        }
        public get RunViewProviderToUse() {
            return {
                RunView: async (params: RunViewParams) => {
                    if (params.EntityName === 'MJ: Query SQLs') {
                        return {
                            Success: true,
                            Results: db.querySQLs.filter((r) => !params.ExtraFilter || params.ExtraFilter.includes(r.ID)),
                            ErrorMessage: '',
                        };
                    }
                    if (params.EntityName === 'MJ: Query Parameters') {
                        return {
                            Success: true,
                            Results: db.queryParameters.filter((r) => !params.ExtraFilter || params.ExtraFilter.includes(r.ID)),
                            ErrorMessage: '',
                        };
                    }
                    return { Success: true, Results: [], ErrorMessage: '' };
                },
            };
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

describe('Finding 62: Query child row edits record pre-edit parent fingerprint first', () => {
    const systemUser = new UserInfo(null, { ID: 'sys-1', Name: 'Sys', Email: 'sys@example.com', Type: 'Owner' });
    const dummyEntityInfo = new EntityInfo();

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
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(systemUser);
    });

    it('MJQuerySQLEntityServer records pre-edit parent fingerprint before writing edited dialect SQL so parent evaluates Stale', async () => {
        const preEditFp = await ComputeQueryFingerprintAsync(
            { SQL: db.querySQL, UsesTemplate: db.queryUsesTemplate, ExternalDataSourceID: db.queryExternalDataSourceID },
            { SQLs: db.querySQLs, Parameters: db.queryParameters },
        );

        const row = new MJQuerySQLEntityServer(dummyEntityInfo, null);
        row.ID = 'sql-1';
        row.QueryID = 'q-parent-1';
        row.SQLDialectID = 'dialect-pg';
        row.SQL = 'SELECT 2 /* edited */';
        row.IsSaved = true;
        expect(await row.Save()).toBe(true);

        expect(eventLog[0]).toBe(`record-parent-fp:${MarkFingerprintRecordedAfterApproval(preEditFp)}`);
        expect(eventLog[1]).toBe('child-save');
        const postEditFp = await ComputeQueryFingerprintAsync(
            { SQL: db.querySQL, UsesTemplate: db.queryUsesTemplate, ExternalDataSourceID: db.queryExternalDataSourceID },
            { SQLs: db.querySQLs, Parameters: db.queryParameters },
        );
        expect(ApprovalStateOf({ Status: 'Approved', ApprovedFingerprint: db.queryApprovedFingerprint }, postEditFp)).toBe('Stale');
    });

    it('MJQueryParameterEntityServer records pre-edit parent fingerprint before updating IsServerSet / IsRequired or deleting a parameter', async () => {
        const preEditFp = await ComputeQueryFingerprintAsync(
            { SQL: db.querySQL, UsesTemplate: db.queryUsesTemplate, ExternalDataSourceID: db.queryExternalDataSourceID },
            { SQLs: db.querySQLs, Parameters: db.queryParameters },
        );

        const param = new MJQueryParameterEntityServer(dummyEntityInfo, null);
        param.ID = 'param-1';
        param.QueryID = 'q-parent-1';
        param.Name = 'Region';
        param.Type = 'string';
        param.IsRequired = true;
        param.IsServerSet = true;
        param.IsSaved = true;
        expect(await param.Save()).toBe(true);

        expect(eventLog[0]).toBe(`record-parent-fp:${MarkFingerprintRecordedAfterApproval(preEditFp)}`);
        expect(eventLog[1]).toBe('child-save');
        const postEditFp = await ComputeQueryFingerprintAsync(
            { SQL: db.querySQL, UsesTemplate: db.queryUsesTemplate, ExternalDataSourceID: db.queryExternalDataSourceID },
            { SQLs: db.querySQLs, Parameters: db.queryParameters },
        );
        expect(ApprovalStateOf({ Status: 'Approved', ApprovedFingerprint: db.queryApprovedFingerprint }, postEditFp)).toBe('Stale');

        // Delete on a second unrecorded query also records pre-delete fingerprint first.
        db.queryApprovedFingerprint = null;
        eventLog.length = 0;
        const preDeleteFp = await ComputeQueryFingerprintAsync(
            { SQL: db.querySQL, UsesTemplate: db.queryUsesTemplate, ExternalDataSourceID: db.queryExternalDataSourceID },
            { SQLs: db.querySQLs, Parameters: db.queryParameters },
        );
        expect(await param.Delete()).toBe(true);
        expect(eventLog[0]).toBe(`record-parent-fp:${MarkFingerprintRecordedAfterApproval(preDeleteFp)}`);
        expect(eventLog[1]).toBe('child-delete');
    });

    it('MJQueryParameterEntityServer skips pre-edit recording when only non-contract fields (Description) change', async () => {
        const param = new MJQueryParameterEntityServer(dummyEntityInfo, null);
        param.ID = 'param-1';
        param.QueryID = 'q-parent-1';
        param.Name = 'Region';
        param.Type = 'string';
        param.IsRequired = false;
        param.ValidationFilters = null;
        param.IsServerSet = false;
        param.Description = 'Updated documentation';
        param.IsSaved = true;

        expect(await param.Save()).toBe(true);
        expect(db.queryApprovedFingerprint).toBeNull();
        expect(eventLog[0]).toBe('child-save');
    });
});
