/**
 * @fileoverview Unit tests for `MJ: Graph Contradiction Sweep Verdicts` server entity guards,
 * concept-delete cleanup, and `PreRunView`/`PostRunView`/`InnerLoad`/GraphQL read security
 * (Decision Q5 / A55 / A69 / Finding 1215).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    BaseEntity,
    CompositeKey,
    DatabaseProviderBase,
    EntityFieldInfo,
    EntityInfo,
    ProviderConfigDataBase,
    ProviderType,
    ServerOperationScopeManager,
    UserInfo,
    UserRoleInfo,
    WellKnownUserSource,
    type DatabasePlatform,
    type IMetadataProvider,
    type RunViewParams,
    type RunViewResult,
    type EntityPermissionType,
} from '@memberjunction/core';
import * as CoreModule from '@memberjunction/core';
import {
    CONTRADICTION_SWEEP_VERDICTS_ENTITY,
    GRAPH_CONTRADICTION_SWEEP_VERDICT_WRITE_OPERATION,
    GraphEngine,
    NeutralGraphNodeLabel,
    type MJGraphContradictionSweepVerdictEntity,
} from '@memberjunction/core-entities';
import {
    CheckSingleContradictionSweepVerdictRecordForUser,
    ContradictionSweepVerdictPostRunViewHook,
    ContradictionSweepVerdictPreRunViewHook,
    DeleteContradictionSweepVerdictsForConcept,
    DoesVerdictQueryProbeRestrictedColumns,
    EnforceContradictionSweepVerdictDirectLoadVisibility,
    GRAPH_CONTRADICTION_SWEEP_VERDICT_PAIR_ORDER_MESSAGE,
    GRAPH_CONTRADICTION_SWEEP_VERDICT_SYSTEM_ONLY_WRITE_MESSAGE,
    MJGraphContradictionSweepVerdictEntityServer,
} from '../custom/GraphContradictionSweepVerdictGuards.server';

const GRAPH_1 = '11111111-1111-4000-8000-000000000001';
const GRAPH_DENIED = '11111111-1111-4000-8000-000000000002';
const CONCEPT_A = '22222222-2222-4000-8000-000000000001';
const CONCEPT_B = '22222222-2222-4000-8000-000000000002';
const CONCEPT_HIDDEN = '22222222-2222-4000-8000-000000000003';
const CONCEPT_REDACTED = '22222222-2222-4000-8000-000000000004';
const PROMPT_RUN_VISIBLE = '33333333-3333-4000-8000-000000000001';
const PROMPT_RUN_HIDDEN = '33333333-3333-4000-8000-000000000002';
const ENT_VERDICTS_ID = '44444444-4444-4000-8000-000000000001';
const ENT_CONCEPTS_ID = '44444444-4444-4000-8000-000000000002';
const ENT_PERMS_ID = '44444444-4444-4000-8000-000000000003';
const ENT_PROMPT_RUNS_ID = '44444444-4444-4000-8000-000000000004';
const SYSTEM_USER_ID = '00000000-0000-4000-8000-000000000001';
const STEWARD_USER_ID = '55555555-5555-4000-8000-000000000001';
const ADMIN_DENIED_ID = '55555555-5555-4000-8000-000000000002';
const OWNER_USER_ID = '55555555-5555-4000-8000-000000000003';
const SAMPLE_FP_A = 'a'.repeat(64);
const SAMPLE_FP_B = 'b'.repeat(64);

function makeUser(
    id: string,
    options?: { type?: 'User' | 'Owner'; roles?: Array<{ id: string; name: string }> },
): UserInfo {
    return new UserInfo(undefined, {
        ID: id,
        Name: `User ${id}`,
        Email: `${id}@example.com`,
        Type: options?.type ?? 'User',
        IsActive: true,
        UserRoles: (options?.roles ?? [{ id: 'role-ui', name: 'UI' }]).map(
            (r) => new UserRoleInfo({ UserID: id, RoleID: r.id, Role: r.name }),
        ),
    });
}

function buildVerdictEntityInfo(): EntityInfo {
    return new EntityInfo({
        ID: ENT_VERDICTS_ID,
        Name: CONTRADICTION_SWEEP_VERDICTS_ENTITY,
        SchemaName: '__mj',
        BaseTable: 'GraphContradictionSweepVerdict',
        BaseView: 'vwGraphContradictionSweepVerdicts',
        Fields: [
            new EntityFieldInfo({ ID: 'fv-id', EntityID: ENT_VERDICTS_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 }),
            new EntityFieldInfo({ ID: 'fv-g', EntityID: ENT_VERDICTS_ID, Name: 'GraphID', Type: 'uniqueidentifier', Sequence: 2 }),
            new EntityFieldInfo({ ID: 'fv-ca', EntityID: ENT_VERDICTS_ID, Name: 'ConceptAID', Type: 'uniqueidentifier', Sequence: 3 }),
            new EntityFieldInfo({ ID: 'fv-cb', EntityID: ENT_VERDICTS_ID, Name: 'ConceptBID', Type: 'uniqueidentifier', Sequence: 4 }),
            new EntityFieldInfo({ ID: 'fv-fpa', EntityID: ENT_VERDICTS_ID, Name: 'ConceptAFingerprint', Type: 'nvarchar', Sequence: 5 }),
            new EntityFieldInfo({ ID: 'fv-fpb', EntityID: ENT_VERDICTS_ID, Name: 'ConceptBFingerprint', Type: 'nvarchar', Sequence: 6 }),
            new EntityFieldInfo({ ID: 'fv-v', EntityID: ENT_VERDICTS_ID, Name: 'Verdict', Type: 'nvarchar', Sequence: 7 }),
            new EntityFieldInfo({ ID: 'fv-conf', EntityID: ENT_VERDICTS_ID, Name: 'Confidence', Type: 'decimal', Sequence: 8 }),
            new EntityFieldInfo({ ID: 'fv-pr', EntityID: ENT_VERDICTS_ID, Name: 'PromptRunID', Type: 'uniqueidentifier', Sequence: 9, AllowsNull: true }),
            new EntityFieldInfo({ ID: 'fv-le', EntityID: ENT_VERDICTS_ID, Name: 'LastEvaluatedAt', Type: 'datetimeoffset', Sequence: 10 }),
            new EntityFieldInfo({ ID: 'fv-can', EntityID: ENT_VERDICTS_ID, Name: 'ConceptA', Type: 'nvarchar', IsVirtual: true, ReadOnly: true, Sequence: 11 }),
            new EntityFieldInfo({ ID: 'fv-cbn', EntityID: ENT_VERDICTS_ID, Name: 'ConceptB', Type: 'nvarchar', IsVirtual: true, ReadOnly: true, Sequence: 12 }),
            new EntityFieldInfo({ ID: 'fv-prn', EntityID: ENT_VERDICTS_ID, Name: 'PromptRun', Type: 'nvarchar', IsVirtual: true, ReadOnly: true, Sequence: 13 }),
        ],
    });
}

class VerdictTestDbProvider extends DatabaseProviderBase {
    public readonly ExecutedSql: Array<{ sql: string; params: unknown[] }> = [];
    public StoredRowsById = new Map<string, Record<string, unknown>>();
    private readonly _dialect: DatabasePlatform;
    private readonly _entities: EntityInfo[];
    private readonly _readablePromptRunIds: Set<string>;
    private readonly _permRows: Array<Record<string, unknown>>;

    public constructor(opts?: {
        dialect?: DatabasePlatform;
        readablePromptRunIds?: string[];
        permRows?: Array<Record<string, unknown>>;
    }) {
        super();
        this._dialect = opts?.dialect ?? 'sqlserver';
        this._readablePromptRunIds = new Set((opts?.readablePromptRunIds ?? []).map((id) => id.toLowerCase()));
        this._permRows = opts?.permRows ?? [
            { ID: 'gp-read-1', GraphID: GRAPH_1, UserID: STEWARD_USER_ID, RoleID: null, PermissionLevel: 'Read' },
            { ID: 'gp-deny-admin', GraphID: GRAPH_1, UserID: ADMIN_DENIED_ID, RoleID: null, PermissionLevel: 'None' },
        ];
        const verdictEntity = buildVerdictEntityInfo();
        const promptRunEntity = new EntityInfo({
            ID: ENT_PROMPT_RUNS_ID,
            Name: 'MJ: AI Prompt Runs',
            BaseTable: 'AIPromptRun',
            BaseView: 'vwAIPromptRuns',
            Fields: [new EntityFieldInfo({ ID: 'fpr-id', EntityID: ENT_PROMPT_RUNS_ID, Name: 'ID', IsPrimaryKey: true, Sequence: 1 })],
            Permissions: [{ ID: 'ep-pr-ui', EntityID: ENT_PROMPT_RUNS_ID, RoleID: 'role-ui', CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false }],
        });
        Object.defineProperty(promptRunEntity, 'UserExemptFromRowLevelSecurity', { value: () => false });
        this._entities = [
            verdictEntity,
            new EntityInfo({ ID: ENT_CONCEPTS_ID, Name: 'MJ: Graph Concepts', BaseTable: 'GraphConcept', BaseView: 'vwGraphConcepts' }),
            new EntityInfo({ ID: ENT_PERMS_ID, Name: 'MJ: Graph Permissions', BaseTable: 'GraphPermission', BaseView: 'vwGraphPermissions' }),
            promptRunEntity,
        ];
    }

    public override get ProviderType(): ProviderType {
        return ProviderType.Database;
    }
    public override get PlatformKey(): DatabasePlatform {
        return this._dialect;
    }
    public override get ConfigData(): ProviderConfigDataBase {
        return { MJCoreSchemaName: '__mj' } as ProviderConfigDataBase;
    }
    public override get Entities(): EntityInfo[] {
        return this._entities;
    }
    public override EntityByName(name: string): EntityInfo | undefined {
        return this._entities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase());
    }
    public override EntityByID(id: string): EntityInfo | undefined {
        return this._entities.find((e) => e.ID.toLowerCase() === id.toLowerCase());
    }
    public override QuoteIdentifier(name: string): string {
        return this._dialect === 'postgresql' ? `"${name}"` : `[${name}]`;
    }
    public override QuoteSchemaAndView(schema: string, obj: string): string {
        return `${this.QuoteIdentifier(schema)}.${this.QuoteIdentifier(obj)}`;
    }
    public override BuildParameterPlaceholder(index: number): string {
        return this._dialect === 'postgresql' ? `$${index + 1}` : `@p${index}`;
    }
    protected override get UUIDFunctionPattern(): RegExp {
        return /^$/;
    }
    protected override get DBDefaultFunctionPattern(): RegExp {
        return /^$/;
    }
    public override async BeginTransaction(): Promise<void> {}
    public override async CommitTransaction(): Promise<void> {}
    public override async RollbackTransaction(): Promise<void> {}

    public override async ExecuteSQL<T>(sql: string, params: unknown[] = []): Promise<Array<T>> {
        this.ExecutedSql.push({ sql, params });
        if (sql.startsWith('SELECT * FROM')) {
            const id = String(params[0] ?? '').toLowerCase();
            const stored = this.StoredRowsById.get(id);
            return (stored ? [{ ...stored }] : []) as unknown as Array<T>;
        }
        return [];
    }

    public override async RunView<T>(params: RunViewParams): Promise<RunViewResult<T>> {
        if (params.EntityName === 'MJ: Graph Permissions') {
            return {
                Success: true,
                Results: this._permRows as unknown as T[],
                RowCount: this._permRows.length,
                TotalRowCount: this._permRows.length,
                ExecutionTime: 0,
                ErrorMessage: '',
                UserViewRunID: '',
            };
        }
        if (params.EntityName === 'MJ: AI Prompt Runs') {
            const rows = Array.from(this._readablePromptRunIds).map((id) => ({ ID: id }));
            return {
                Success: true,
                Results: rows as unknown as T[],
                RowCount: rows.length,
                TotalRowCount: rows.length,
                ExecutionTime: 0,
                ErrorMessage: '',
                UserViewRunID: '',
            };
        }
        if (params.EntityName === CONTRADICTION_SWEEP_VERDICTS_ENTITY) {
            const rows = Array.from(this.StoredRowsById.values());
            return {
                Success: true,
                Results: rows as unknown as T[],
                RowCount: rows.length,
                TotalRowCount: rows.length,
                ExecutionTime: 0,
                ErrorMessage: '',
                UserViewRunID: '',
            };
        }
        return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
    }
}

describe('MJGraphContradictionSweepVerdictEntityServer & Read Security (Decision Q5 / A55 / A69)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('enforces system-only writes across CheckPermissions, ValidateAsync, Save, and Delete, plus canonical pair & field invariants', async () => {
        const provider = new VerdictTestDbProvider({ dialect: 'sqlserver' });
        const entityInfo = provider.EntityByName(CONTRADICTION_SWEEP_VERDICTS_ENTITY)!;
        const ownerUser = makeUser(OWNER_USER_ID, { type: 'Owner' });
        const sysUser = makeUser(SYSTEM_USER_ID, { type: 'Owner' });
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);

        // 1. Even Owner is refused CheckPermissions(Create/Update/Delete) & ValidateAsync/Save/Delete outside ServerEngine scope
        const clientVerdict = new MJGraphContradictionSweepVerdictEntityServer(entityInfo, provider);
        clientVerdict.ContextCurrentUser = ownerUser;
        clientVerdict.NewRecord();
        clientVerdict.GraphID = GRAPH_1;
        clientVerdict.ConceptAID = CONCEPT_A;
        clientVerdict.ConceptBID = CONCEPT_B;
        clientVerdict.ConceptAFingerprint = SAMPLE_FP_A;
        clientVerdict.ConceptBFingerprint = SAMPLE_FP_B;
        clientVerdict.Verdict = 'Consistent';
        clientVerdict.Confidence = 0.9;

        expect(clientVerdict.CheckPermissions(CoreModule.EntityPermissionType.Create, false)).toBe(false);
        expect(clientVerdict.CheckPermissions(CoreModule.EntityPermissionType.Update, false)).toBe(false);
        expect(clientVerdict.CheckPermissions(CoreModule.EntityPermissionType.Delete, false)).toBe(false);
        expect(() => clientVerdict.CheckPermissions(CoreModule.EntityPermissionType.Create, true)).toThrow(
            GRAPH_CONTRADICTION_SWEEP_VERDICT_SYSTEM_ONLY_WRITE_MESSAGE,
        );
        const valDenied = await clientVerdict.ValidateAsync();
        expect(valDenied.Success).toBe(false);
        expect(valDenied.Errors[0]?.Message).toBe(GRAPH_CONTRADICTION_SWEEP_VERDICT_SYSTEM_ONLY_WRITE_MESSAGE);
        expect(await clientVerdict.Save()).toBe(false);
        expect(clientVerdict.LatestResult?.Message).toBe(GRAPH_CONTRADICTION_SWEEP_VERDICT_SYSTEM_ONLY_WRITE_MESSAGE);

        // 2. Direct ClientCrudBoundary blocks even when an inner ServerEngine frame exists
        await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_CONTRADICTION_SWEEP_VERDICT_WRITE_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [CONTRADICTION_SWEEP_VERDICTS_ENTITY],
                userId: sysUser.ID,
            },
            async () => {
                await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(async () => {
                    expect(await clientVerdict.Save()).toBe(false);
                });
            },
        );

        // 3. Inside valid ServerEngine scope: invalid pair ordering (A >= B), empty fingerprint, or invalid confidence fail validation
        await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_CONTRADICTION_SWEEP_VERDICT_WRITE_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [CONTRADICTION_SWEEP_VERDICTS_ENTITY],
                userId: sysUser.ID,
            },
            async () => {
                // Reversed pair ConceptB < ConceptA -> invalid
                const badOrder = new MJGraphContradictionSweepVerdictEntityServer(entityInfo, provider);
                badOrder.ContextCurrentUser = sysUser;
                badOrder.NewRecord();
                badOrder.GraphID = GRAPH_1;
                badOrder.ConceptAID = CONCEPT_B;
                badOrder.ConceptBID = CONCEPT_A;
                badOrder.ConceptAFingerprint = SAMPLE_FP_A;
                badOrder.ConceptBFingerprint = SAMPLE_FP_B;
                badOrder.Verdict = 'Unrelated';
                badOrder.Confidence = 0.8;
                const badOrderRes = await badOrder.ValidateAsync();
                expect(badOrderRes.Success).toBe(false);
                expect(badOrderRes.Errors[0]?.Message).toBe(GRAPH_CONTRADICTION_SWEEP_VERDICT_PAIR_ORDER_MESSAGE);

                // Out-of-range confidence
                const badConf = new MJGraphContradictionSweepVerdictEntityServer(entityInfo, provider);
                badConf.ContextCurrentUser = sysUser;
                badConf.NewRecord();
                badConf.GraphID = GRAPH_1;
                badConf.ConceptAID = CONCEPT_A;
                badConf.ConceptBID = CONCEPT_B;
                badConf.ConceptAFingerprint = SAMPLE_FP_A;
                badConf.ConceptBFingerprint = SAMPLE_FP_B;
                badConf.Verdict = 'Consistent';
                badConf.Confidence = 1.25;
                expect((await badConf.ValidateAsync()).Success).toBe(false);

                // Valid save inserts directly via SQL & Delete executes direct SQL DELETE
                const valid = new MJGraphContradictionSweepVerdictEntityServer(entityInfo, provider);
                valid.ContextCurrentUser = sysUser;
                valid.NewRecord();
                valid.ID = '66666666-6666-4000-8000-000000000001';
                valid.GraphID = GRAPH_1;
                valid.ConceptAID = CONCEPT_A;
                valid.ConceptBID = CONCEPT_B;
                valid.ConceptAFingerprint = SAMPLE_FP_A;
                valid.ConceptBFingerprint = SAMPLE_FP_B;
                valid.Verdict = 'Consistent';
                valid.Confidence = 0.91;
                provider.StoredRowsById.set(valid.ID.toLowerCase(), {
                    ID: valid.ID,
                    GraphID: GRAPH_1,
                    ConceptAID: CONCEPT_A,
                    ConceptBID: CONCEPT_B,
                    ConceptAFingerprint: SAMPLE_FP_A,
                    ConceptBFingerprint: SAMPLE_FP_B,
                    Verdict: 'Consistent',
                    Confidence: 0.91,
                    PromptRunID: null,
                    LastEvaluatedAt: new Date(),
                });
                expect(await valid.Save()).toBe(true);
                expect(provider.ExecutedSql.some((q) => q.sql.startsWith('INSERT INTO [__mj].[GraphContradictionSweepVerdict]'))).toBe(true);

                // Client Delete on loaded saved record is still refused outside scope
                valid.ContextCurrentUser = ownerUser;
                await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(async () => {
                    expect(await valid.Delete()).toBe(false);
                });

                valid.ContextCurrentUser = sysUser;
                expect(await valid.Delete()).toBe(true);
                expect(provider.ExecutedSql.some((q) => q.sql.startsWith('DELETE FROM [__mj].[GraphContradictionSweepVerdict]'))).toBe(true);
            },
        );
    });

    it('DeleteContradictionSweepVerdictsForConcept issues parameterized SQL DELETE for both SQL Server and PostgreSQL', async () => {
        const sysUser = makeUser(SYSTEM_USER_ID, { type: 'Owner' });
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);

        for (const dialect of ['sqlserver', 'postgresql'] as const) {
            const prov = new VerdictTestDbProvider({ dialect });
            await DeleteContradictionSweepVerdictsForConcept(CONCEPT_A, sysUser, prov);
            const del = prov.ExecutedSql.find((q) => q.sql.startsWith('DELETE FROM'));
            expect(del).toBeDefined();
            if (dialect === 'postgresql') {
                expect(del!.sql).toContain('"__mj"."GraphContradictionSweepVerdict"');
                expect(del!.sql).toContain('"ConceptAID" = $1 OR "ConceptBID" = $2');
            } else {
                expect(del!.sql).toContain('[__mj].[GraphContradictionSweepVerdict]');
                expect(del!.sql).toContain('[ConceptAID] = @p0 OR [ConceptBID] = @p1');
            }
            expect(del!.params).toEqual([CONCEPT_A, CONCEPT_A]);
        }
    });

    it('enforces per-graph Read, endpoint ResolveVisibility, PromptRunID redaction, and probe-column drop across RunView, InnerLoad, and GraphQL single-record checker', async () => {
        const steward = makeUser(STEWARD_USER_ID);
        const deniedAdmin = makeUser(ADMIN_DENIED_ID, { roles: [{ id: 'r-admin', name: 'Administrator' }] });
        const owner = makeUser(OWNER_USER_ID, { type: 'Owner' });
        const provider = new VerdictTestDbProvider({
            readablePromptRunIds: [PROMPT_RUN_VISIBLE],
        });

        vi.spyOn(CoreModule, 'ResolveVisibility').mockImplementation(async (refs, _u, opts) => {
            const prov = opts?.Provider!;
            const map = new Map<string, CoreModule.VisibilityDecision>();
            for (const r of refs) {
                const outcome = r.RecordID.toLowerCase() === CONCEPT_HIDDEN.toLowerCase()
                    ? 'Hidden'
                    : r.RecordID.toLowerCase() === CONCEPT_REDACTED.toLowerCase()
                      ? 'Redacted'
                      : 'Allowed';
                map.set(CoreModule.FormatVisibilityNodeKey(r, prov), {
                    Node: r,
                    Outcome: outcome,
                    DecidingStep: 'Rule',
                    Reason: outcome,
                });
            }
            return map;
        });

        const rawRows = [
            // 1. Both Allowed + readable PromptRunID -> intact
            {
                ID: 'v-allowed',
                GraphID: GRAPH_1,
                ConceptAID: CONCEPT_A,
                ConceptBID: CONCEPT_B,
                ConceptA: 'Public Policy A',
                ConceptB: 'Public Policy B',
                Verdict: 'Consistent',
                Confidence: 0.9,
                PromptRunID: PROMPT_RUN_VISIBLE,
                PromptRun: 'Run Visible',
            },
            // 2. Unreadable PromptRunID (both concepts Allowed) -> PromptRunID & PromptRun nulled
            {
                ID: 'v-prompt-hidden',
                GraphID: GRAPH_1,
                ConceptAID: CONCEPT_A,
                ConceptBID: CONCEPT_B,
                ConceptA: 'Public Policy A',
                ConceptB: 'Public Policy B',
                Verdict: 'Unrelated',
                Confidence: 0.85,
                PromptRunID: PROMPT_RUN_HIDDEN,
                PromptRun: 'Secret Run',
            },
            // 3. Redacted Concept B -> ConceptB replaced with NeutralGraphNodeLabel & PromptRunID nulled
            {
                ID: 'v-redacted',
                GraphID: GRAPH_1,
                ConceptAID: CONCEPT_A,
                ConceptBID: CONCEPT_REDACTED,
                ConceptA: 'Public Policy A',
                ConceptB: 'Secret Restricted Concept',
                Verdict: 'Contradicts',
                Confidence: 0.94,
                PromptRunID: PROMPT_RUN_VISIBLE,
                PromptRun: 'Run Visible',
            },
            // 4. Hidden Concept B -> DROPPED
            {
                ID: 'v-hidden-concept',
                GraphID: GRAPH_1,
                ConceptAID: CONCEPT_A,
                ConceptBID: CONCEPT_HIDDEN,
                ConceptA: 'Public Policy A',
                ConceptB: 'Totally Hidden Concept',
                Verdict: 'Unrelated',
                Confidence: 0.7,
                PromptRunID: PROMPT_RUN_VISIBLE,
                PromptRun: 'Run Visible',
            },
            // 5. Unreadable graph -> DROPPED
            {
                ID: 'v-denied-graph',
                GraphID: GRAPH_DENIED,
                ConceptAID: CONCEPT_A,
                ConceptBID: CONCEPT_B,
                ConceptA: 'Denied Graph Policy A',
                ConceptB: 'Denied Graph Policy B',
                Verdict: 'Consistent',
                Confidence: 0.95,
                PromptRunID: PROMPT_RUN_VISIBLE,
                PromptRun: 'Run Visible',
            },
        ];

        // Standard structural query: keeps v-allowed, v-prompt-hidden (PromptRun nulled), v-redacted (neutral label + PromptRun nulled)
        const stdParams: RunViewParams = {
            EntityName: CONTRADICTION_SWEEP_VERDICTS_ENTITY,
            Fields: ['ID', 'Verdict', 'ConceptA', 'ConceptB', 'PromptRunID', 'PromptRun'],
            ExtraFilter: `GraphID = '${GRAPH_1}'`,
            OrderBy: 'LastEvaluatedAt DESC',
            ResultType: 'simple',
        };
        await ContradictionSweepVerdictPreRunViewHook(stdParams, steward, provider);
        expect(stdParams.Fields).toContain('ConceptAID');
        const outStd = await ContradictionSweepVerdictPostRunViewHook(
            stdParams,
            { Success: true, Results: rawRows, RowCount: rawRows.length, TotalRowCount: rawRows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
            steward,
            provider,
        );
        const keptStd = outStd.Results as Array<Record<string, unknown>>;
        expect(keptStd.map((r) => r['ID'])).toEqual(['v-allowed', 'v-prompt-hidden', 'v-redacted']);
        expect(keptStd[0]['PromptRunID']).toBe(PROMPT_RUN_VISIBLE);
        expect(keptStd[1]['PromptRunID']).toBeNull();
        expect(keptStd[1]['PromptRun']).toBeNull();
        expect(keptStd[2]['ConceptB']).toBe(NeutralGraphNodeLabel('MJ: Graph Concepts', CONCEPT_REDACTED));
        expect(keptStd[2]['ConceptB']).not.toBe('Secret Restricted Concept');
        expect(keptStd[2]['PromptRunID']).toBeNull();
        // Synthetic ConceptAID field stripped back out
        expect('ConceptAID' in keptStd[0]).toBe(false);

        // Probe query (filtering on ConceptB virtual name or PromptRunID) drops redacted / unreadable-PromptRun rows to prevent existence oracles!
        expect(DoesVerdictQueryProbeRestrictedColumns({ EntityName: CONTRADICTION_SWEEP_VERDICTS_ENTITY, ExtraFilter: "ConceptB LIKE '%Secret%'" })).toBe(true);
        expect(DoesVerdictQueryProbeRestrictedColumns({ EntityName: CONTRADICTION_SWEEP_VERDICTS_ENTITY, OrderBy: 'PromptRunID ASC' })).toBe(true);
        expect(DoesVerdictQueryProbeRestrictedColumns(stdParams)).toBe(false);

        const probeParams: RunViewParams = {
            EntityName: CONTRADICTION_SWEEP_VERDICTS_ENTITY,
            ExtraFilter: "ConceptB LIKE '%Secret%'",
            ResultType: 'simple',
        };
        const outProbe = await ContradictionSweepVerdictPostRunViewHook(
            probeParams,
            { Success: true, Results: rawRows, RowCount: rawRows.length, TotalRowCount: rawRows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
            steward,
            provider,
        );
        expect((outProbe.Results as Array<Record<string, unknown>>).map((r) => r['ID'])).toEqual(['v-allowed']);

        // Direct user None deny on GRAPH_1 drops all GRAPH_1 verdicts even for Admin (while GRAPH_DENIED without None deny stays visible to Admin)!
        const outDeniedAdmin = await ContradictionSweepVerdictPostRunViewHook(
            { EntityName: CONTRADICTION_SWEEP_VERDICTS_ENTITY, ResultType: 'simple' },
            { Success: true, Results: rawRows, RowCount: rawRows.length, TotalRowCount: rawRows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
            deniedAdmin,
            provider,
        );
        expect((outDeniedAdmin.Results as Array<Record<string, unknown>>).map((r) => r['ID'])).toEqual(['v-denied-graph']);

        // Single-record GraphQL checker: returns false for Hidden/denied graph, mutates Redacted record in-place & returns true, exempts Owner
        expect(await CheckSingleContradictionSweepVerdictRecordForUser(provider, steward, CONTRADICTION_SWEEP_VERDICTS_ENTITY, { ...rawRows[3] })).toBe(false);
        expect(await CheckSingleContradictionSweepVerdictRecordForUser(provider, steward, CONTRADICTION_SWEEP_VERDICTS_ENTITY, { ...rawRows[4] })).toBe(false);
        const singleRedacted = { ...rawRows[2] };
        expect(await CheckSingleContradictionSweepVerdictRecordForUser(provider, steward, CONTRADICTION_SWEEP_VERDICTS_ENTITY, singleRedacted)).toBe(true);
        expect(singleRedacted['ConceptB']).toBe(NeutralGraphNodeLabel('MJ: Graph Concepts', CONCEPT_REDACTED));
        expect(singleRedacted['PromptRunID']).toBeNull();
        expect(await CheckSingleContradictionSweepVerdictRecordForUser(provider, owner, CONTRADICTION_SWEEP_VERDICTS_ENTITY, { ...rawRows[3] })).toBe(true);

        // Direct InnerLoad enforcement helper (EnforceContradictionSweepVerdictDirectLoadVisibility)
        const verdictEntityInfo = provider.EntityByName(CONTRADICTION_SWEEP_VERDICTS_ENTITY)!;
        const hiddenEnt = new MJGraphContradictionSweepVerdictEntityServer(verdictEntityInfo, provider);
        await hiddenEnt.LoadFromData({
            ID: 'v-hidden-ent',
            GraphID: GRAPH_1,
            ConceptAID: CONCEPT_A,
            ConceptBID: CONCEPT_HIDDEN,
            ConceptAFingerprint: SAMPLE_FP_A,
            ConceptBFingerprint: SAMPLE_FP_B,
            Verdict: 'Unrelated',
            Confidence: 0.7,
        });
        expect(await EnforceContradictionSweepVerdictDirectLoadVisibility(hiddenEnt, steward, provider)).toBe(false);

        const redactedEnt = new MJGraphContradictionSweepVerdictEntityServer(verdictEntityInfo, provider);
        await redactedEnt.LoadFromData({ ...rawRows[2], ConceptAFingerprint: SAMPLE_FP_A, ConceptBFingerprint: SAMPLE_FP_B });
        expect(await EnforceContradictionSweepVerdictDirectLoadVisibility(redactedEnt, steward, provider)).toBe(true);
        expect(redactedEnt.ConceptB).toBe(NeutralGraphNodeLabel('MJ: Graph Concepts', CONCEPT_REDACTED));
        expect(redactedEnt.PromptRunID).toBeNull();

        // Blocking B1: BaseEntity .Load(ID) on MJGraphContradictionSweepVerdictEntityServer must route through InnerLoad (never bypass security guards)
        const baseInnerLoadSpy = vi
            .spyOn(BaseEntity.prototype, 'InnerLoad')
            .mockImplementation(async function mockBaseLoad(this: BaseEntity, key: CompositeKey): Promise<boolean> {
                const targetId = String(key.KeyValuePairs[0]?.Value ?? '');
                const payload =
                    targetId === 'v-hidden-ent'
                        ? {
                              ID: 'v-hidden-ent',
                              GraphID: GRAPH_1,
                              ConceptAID: CONCEPT_A,
                              ConceptBID: CONCEPT_HIDDEN,
                              ConceptAFingerprint: SAMPLE_FP_A,
                              ConceptBFingerprint: SAMPLE_FP_B,
                              Verdict: 'Unrelated',
                              Confidence: 0.7,
                          }
                        : {
                              ...rawRows[2],
                              ConceptAFingerprint: SAMPLE_FP_A,
                              ConceptBFingerprint: SAMPLE_FP_B,
                          };
                await this.LoadFromData(payload);
                return true;
            });

        const loadHiddenVerdict = new MJGraphContradictionSweepVerdictEntityServer(verdictEntityInfo, provider);
        loadHiddenVerdict.ContextCurrentUser = steward;
        expect(await loadHiddenVerdict.Load('v-hidden-ent')).toBe(false);
        expect(loadHiddenVerdict.IsSaved).toBe(false);
        expect(loadHiddenVerdict.ID).not.toBe('v-hidden-ent');
        expect(loadHiddenVerdict.GraphID).toBeNull();

        const loadRedactedVerdict = new MJGraphContradictionSweepVerdictEntityServer(verdictEntityInfo, provider);
        loadRedactedVerdict.ContextCurrentUser = steward;
        expect(await loadRedactedVerdict.Load('v-redacted')).toBe(true);
        expect(loadRedactedVerdict.ConceptB).toBe(NeutralGraphNodeLabel('MJ: Graph Concepts', CONCEPT_REDACTED));
        expect(loadRedactedVerdict.PromptRunID).toBeNull();
        expect(baseInnerLoadSpy).toHaveBeenCalledTimes(2);
    });
});
