/**
 * @fileoverview Unit tests for Canon Wave 7 evidence server guards and read-security hooks
 * (Decisions A55, A62, and Slice 7.1 prompt-run gate on per-item rows).
 */

import { describe, expect, it, vi } from 'vitest';
import {
    DatabaseProviderBase,
    EntityPermissionType,
    ServerOperationScopeManager,
    WellKnownUserSource,
    type IMetadataProvider,
    type RunViewParams,
    type UserInfo,
} from '@memberjunction/core';
import {
    GRAPH_EXTRACTION_EVAL_WRITE_OPERATION,
    GRAPH_SCORECARD_WRITE_OPERATION,
} from '@memberjunction/core-entities';
import {
    GRAPH_EVIDENCE_SYSTEM_ONLY_WRITE_MESSAGE,
    GRAPH_EXTRACTION_EVAL_ITEMS_ENTITY,
    GRAPH_EXTRACTION_EVAL_RUNS_ENTITY,
    GRAPH_SCORECARD_EVAL_RUN_MISMATCH_MESSAGE,
    GRAPH_SCORECARD_MEASURES_ENTITY,
    GRAPH_SCORECARD_RUNS_ENTITY,
    MJGraphExtractionEvaluationRunEntityServer,
    MJGraphScorecardRunEntityServer,
} from '../custom/GraphWave7EvidenceGuards.server';
import {
    GraphExtractionEvalItemPostRunViewHook,
    GraphScorecardRunPostRunViewHook,
} from '../custom/GraphWave7EvidenceReadSecurityHooks';

const GRAPH_A = '11111111-1111-4111-8111-111111111111';
const GRAPH_B = '22222222-2222-4222-8222-222222222222';
const EVAL_RUN_A = '33333333-3333-4333-8333-333333333333';
const EVAL_RUN_B = '44444444-4444-4444-8444-444444444444';
const EVAL_RUN_CORPUS = '55555555-5555-4555-8555-555555555555';
const PROMPT_RUN_READABLE = '66666666-6666-4666-8666-666666666666';
const PROMPT_RUN_HIDDEN = '77777777-7777-4777-8777-777777777777';

describe('GraphWave7EvidenceGuards & ReadSecurityHooks (A55, A62, Slice 7.1)', () => {
    it('exports expected entity and refusal constants', () => {
        expect(GRAPH_SCORECARD_RUNS_ENTITY).toBe('MJ: Graph Scorecard Runs');
        expect(GRAPH_SCORECARD_MEASURES_ENTITY).toBe('MJ: Graph Scorecard Measures');
        expect(GRAPH_EXTRACTION_EVAL_RUNS_ENTITY).toBe('MJ: Graph Extraction Evaluation Runs');
        expect(GRAPH_EXTRACTION_EVAL_ITEMS_ENTITY).toBe('MJ: Graph Extraction Evaluation Items');
        expect(GRAPH_EVIDENCE_SYSTEM_ONLY_WRITE_MESSAGE).toContain('Decision A55');
        expect(GRAPH_SCORECARD_EVAL_RUN_MISMATCH_MESSAGE).toContain('Decision A62');
        expect(GRAPH_SCORECARD_WRITE_OPERATION).toBe('Canon.Scorecard.WriteRun');
        expect(GRAPH_EXTRACTION_EVAL_WRITE_OPERATION).toBe('Canon.ExtractionEval.WriteRun');
    });

    it('refuses client CRUD Save and Delete on MJGraphScorecardRunEntityServer outside server scope (A55)', async () => {
        const entity = Object.create(MJGraphScorecardRunEntityServer.prototype) as MJGraphScorecardRunEntityServer;
        const fields = new Map<string, unknown>([
            ['ID', 'sc-1'],
            ['GraphID', GRAPH_A],
            ['ExtractionEvaluationRunID', null],
        ]);
        Object.defineProperty(entity, 'ResultHistory', { value: [], writable: true });
        Object.defineProperty(entity, 'IsSaved', { value: false, writable: true });
        Object.defineProperty(entity, 'ContextCurrentUser', {
            value: { ID: 'u-ui-1', Type: 'User', UserRoles: [] } as unknown as UserInfo,
            writable: true,
        });
        Object.defineProperty(entity, 'Get', { value: (k: string) => fields.get(k) });

        const saved = await entity.Save();
        expect(saved).toBe(false);
        expect(entity.ResultHistory[0]?.Message).toContain('Decision A55');

        const deleted = await entity.Delete();
        expect(deleted).toBe(false);
        expect(entity.ResultHistory[1]?.Message).toContain('Decision A55');
    });

    it('enforces A62 GraphID consistency on ExtractionEvaluationRunID (accepts null or matching GraphID, rejects different GraphID)', async () => {
        const sysUser = { ID: 'u-sys', Type: 'Owner', UserRoles: [] } as unknown as UserInfo;
        const evalRunsById = new Map<string, { ID: string; GraphID: string | null }>([
            [EVAL_RUN_A, { ID: EVAL_RUN_A, GraphID: GRAPH_A }],
            [EVAL_RUN_B, { ID: EVAL_RUN_B, GraphID: GRAPH_B }],
            [EVAL_RUN_CORPUS, { ID: EVAL_RUN_CORPUS, GraphID: null }],
        ]);
        const mockProvider = {
            ProviderType: 'Database',
            EntityByName: () => ({ ID: 'ent-eval' }),
            RunView: async (params: RunViewParams) => {
                const match = (params.ExtraFilter ?? '').match(/'([^']+)'/);
                const id = match?.[1] ?? '';
                const row = evalRunsById.get(id);
                return { Success: true, Results: row ? [row] : [] };
            },
        } as unknown as IMetadataProvider;
        const sysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);

        try {
            const makeEntity = (evalRunId: string | null) => {
                const entity = Object.create(MJGraphScorecardRunEntityServer.prototype) as MJGraphScorecardRunEntityServer;
                Object.defineProperty(entity, 'ResultHistory', { value: [], writable: true });
                Object.defineProperty(entity, 'IsSaved', { value: false, writable: true });
                Object.defineProperty(entity, 'ContextCurrentUser', { value: sysUser, writable: true });
                Object.defineProperty(entity, 'ProviderToUse', { value: mockProvider, writable: true });
                Object.defineProperty(entity, 'GraphID', { get: () => GRAPH_A });
                Object.defineProperty(entity, 'ExtractionEvaluationRunID', { get: () => evalRunId });
                Object.defineProperty(entity, 'ID', { get: () => 'sc-a62' });
                return entity;
            };

            // Mismatched GraphID (EVAL_RUN_B belongs to GRAPH_B, scorecard belongs to GRAPH_A) -> REFUSED!
            const bad = makeEntity(EVAL_RUN_B);
            const badSave = await ServerOperationScopeManager.Instance.RunWithAuthority(
                {
                    operationKey: GRAPH_SCORECARD_WRITE_OPERATION,
                    allowedEntities: [GRAPH_SCORECARD_RUNS_ENTITY],
                    source: 'ServerEngine',
                    userId: sysUser.ID,
                },
                async () => bad.Save({ ReplayOnly: true }),
            );
            expect(badSave).toBe(false);
            expect(bad.ResultHistory[0]?.Message).toContain('Decision A62');
        } finally {
            sysSpy.mockRestore();
        }
    });

    it('drops extraction evaluation item rows for users who cannot read the linked MJ: AI Prompt Runs row (Slice 7.1)', async () => {
        const uiUser = {
            ID: 'u-ui-restricted',
            Type: 'User',
            UserRoles: [{ RoleID: 'r-ui', Role: 'UI' }],
        } as unknown as UserInfo;
        const sysUser = { ID: 'u-sys', Type: 'Owner', UserRoles: [] } as unknown as UserInfo;

        const mockProvider = {
            ProviderType: 'Database',
            Entities: [],
            EntityByName: (name: string) => {
                if (name === 'MJ: AI Prompt Runs') {
                    return {
                        ID: 'ent-pr',
                        Name: name,
                        GetUserPermisions: () => ({ CanRead: true }),
                        UserExemptFromRowLevelSecurity: (_u: UserInfo, _t: EntityPermissionType) => false,
                    };
                }
                if (name === 'MJ: Graph Permissions') {
                    return { ID: 'ent-gp', Name: name };
                }
                return { ID: `ent-${name}`, Name: name };
            },
            RunView: async (params: RunViewParams, user?: UserInfo) => {
                if (params.EntityName === 'MJ: Graph Permissions') {
                    return {
                        Success: true,
                        Results: [{ GraphID: GRAPH_A, UserID: uiUser.ID, RoleID: null, PermissionLevel: 'Read' }],
                    };
                }
                if (params.EntityName === GRAPH_EXTRACTION_EVAL_RUNS_ENTITY) {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: EVAL_RUN_A,
                                GraphID: GRAPH_A,
                                Details: JSON.stringify({ promptRunIds: [PROMPT_RUN_HIDDEN] }),
                            },
                        ],
                    };
                }
                if (params.EntityName === 'MJ: AI Prompt Runs') {
                    // Simulate UI RLS: caller can read PROMPT_RUN_READABLE only, NOT PROMPT_RUN_HIDDEN!
                    if (user?.ID === uiUser.ID) {
                        const filter = params.ExtraFilter ?? '';
                        const visible = filter.includes(PROMPT_RUN_READABLE) ? [{ ID: PROMPT_RUN_READABLE }] : [];
                        return { Success: true, Results: visible };
                    }
                    return { Success: true, Results: [{ ID: PROMPT_RUN_READABLE }, { ID: PROMPT_RUN_HIDDEN }] };
                }
                return { Success: true, Results: [] };
            },
        } as unknown as IMetadataProvider;

        const sysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
        try {
            const params: RunViewParams = {
                EntityName: GRAPH_EXTRACTION_EVAL_ITEMS_ENTITY,
                ResultType: 'simple',
            };
            const rawResult = {
                Success: true,
                Results: [
                    { ID: 'item-1', EvaluationRunID: EVAL_RUN_A, PromptRunID: PROMPT_RUN_READABLE, ItemName: 'Readable Item' },
                    { ID: 'item-2', EvaluationRunID: EVAL_RUN_A, PromptRunID: PROMPT_RUN_HIDDEN, ItemName: 'Hidden Prompt Item' },
                    { ID: 'item-3', EvaluationRunID: EVAL_RUN_A, PromptRunID: null, ItemName: 'Missed Gold With Hidden Parent Prompts' },
                ],
                RowCount: 3,
                TotalRowCount: 3,
                StartTime: new Date(),
                EndTime: new Date(),
                ExecutionTime: 1,
                ErrorMessage: '',
                UserViewRunID: '',
            };

            const filtered = await GraphExtractionEvalItemPostRunViewHook(params, rawResult, uiUser, mockProvider);
            expect(filtered.Results).toHaveLength(1);
            expect((filtered.Results[0] as { ID: string }).ID).toBe('item-1');
            expect(filtered.TotalRowCount).toBe(1);

            // Also verify GraphScorecardRunPostRunViewHook drops unreadable Graph B rows
            const scParams: RunViewParams = { EntityName: GRAPH_SCORECARD_RUNS_ENTITY, ResultType: 'simple' };
            const scRaw = {
                ...rawResult,
                Results: [
                    { ID: 'sc-a', GraphID: GRAPH_A },
                    { ID: 'sc-b', GraphID: GRAPH_B },
                ],
                RowCount: 2,
                TotalRowCount: 2,
            };
            const scFiltered = await GraphScorecardRunPostRunViewHook(scParams, scRaw, uiUser, mockProvider);
            expect(scFiltered.Results).toHaveLength(1);
            expect((scFiltered.Results[0] as { ID: string }).ID).toBe('sc-a');
        } finally {
            sysSpy.mockRestore();
        }
    });

    it('clears GraphScorecardRun.ExtractionEvaluationRunID before deleting an evaluation run (Decision S20)', async () => {
        const sysUser = { ID: 'u-sys', Type: 'Owner', UserRoles: [] } as unknown as UserInfo;
        const executedSql: Array<{ Sql: string; Params: unknown[] }> = [];

        const dbProvider = Object.create(DatabaseProviderBase.prototype) as DatabaseProviderBase;
        Object.defineProperty(dbProvider, 'ProviderType', { value: 'Database' });
        Object.defineProperty(dbProvider, 'ConfigData', { value: { MJCoreSchemaName: '__mj' } });
        Object.defineProperty(dbProvider, 'EntityByName', { value: () => ({ ID: 'ent-eval' }) });
        Object.defineProperty(dbProvider, 'QuoteSchemaAndView', {
            value: (schema: string, name: string) => `[${schema}].[${name}]`,
        });
        Object.defineProperty(dbProvider, 'QuoteIdentifier', {
            value: (name: string) => `[${name}]`,
        });
        Object.defineProperty(dbProvider, 'BuildParameterPlaceholder', {
            value: (idx: number) => `@p${idx}`,
        });
        Object.defineProperty(dbProvider, 'ExecuteSQL', {
            value: vi.fn(async (sql: string, params: unknown[]) => {
                executedSql.push({ Sql: sql, Params: params });
                return [];
            }),
        });
        Object.defineProperty(dbProvider, 'BeginTransaction', { value: vi.fn(async () => undefined) });
        Object.defineProperty(dbProvider, 'CommitTransaction', { value: vi.fn(async () => undefined) });
        Object.defineProperty(dbProvider, 'RollbackTransaction', { value: vi.fn(async () => undefined) });

        const entity = Object.create(
            MJGraphExtractionEvaluationRunEntityServer.prototype,
        ) as MJGraphExtractionEvaluationRunEntityServer;
        Object.defineProperty(entity, 'ResultHistory', { value: [], writable: true });
        Object.defineProperty(entity, 'IsSaved', { value: true, writable: true });
        Object.defineProperty(entity, 'ContextCurrentUser', { value: sysUser, writable: true });
        Object.defineProperty(entity, 'ProviderToUse', { value: dbProvider, writable: true });
        Object.defineProperty(entity, 'EntityInfo', {
            value: { Name: GRAPH_EXTRACTION_EVAL_RUNS_ENTITY, BaseTable: 'GraphExtractionEvaluationRun' },
        });
        Object.defineProperty(entity, 'Fields', {
            value: [{ Name: 'ID', Value: EVAL_RUN_A }],
        });

        const sysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
        try {
            const deleted = await ServerOperationScopeManager.Instance.RunWithAuthority(
                {
                    operationKey: GRAPH_EXTRACTION_EVAL_WRITE_OPERATION,
                    allowedEntities: [GRAPH_EXTRACTION_EVAL_RUNS_ENTITY],
                    source: 'ServerEngine',
                    userId: sysUser.ID,
                },
                async () => entity.Delete(),
            );
            expect(deleted).toBe(true);
            expect(executedSql).toHaveLength(2);
            expect(executedSql[0].Sql).toContain('UPDATE [__mj].[GraphScorecardRun] SET [ExtractionEvaluationRunID] = NULL WHERE [ExtractionEvaluationRunID] = @p0');
            expect(executedSql[0].Params).toEqual([EVAL_RUN_A]);
            expect(executedSql[1].Sql).toContain('DELETE FROM [__mj].[GraphExtractionEvaluationRun] WHERE [ID] = @p0');
            expect(executedSql[1].Params).toEqual([EVAL_RUN_A]);
        } finally {
            sysSpy.mockRestore();
        }
    });
});
