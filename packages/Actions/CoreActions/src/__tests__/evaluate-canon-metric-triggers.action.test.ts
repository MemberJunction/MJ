/**
 * @fileoverview Unit test for EvaluateCanonMetricTriggersAction (Wave 8 Slice 8.2 / ADV-5):
 * verifies an all-graphs sweep filters to approvable graphs so a readable-but-not-approvable
 * graph never aborts evaluation of approvable graphs.
 */

import { describe, expect, it, vi } from 'vitest';
import { RunView, WellKnownUserSource, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { CanonGraphEngine, GraphEngine, type MJGraphEntity } from '@memberjunction/core-entities';
import { RunActionParams } from '@memberjunction/actions-base';
import { EvaluateCanonMetricTriggersAction } from '../custom/data/evaluate-canon-metric-triggers.action';
import * as triggerService from '../custom/data/canon-metric-trigger.service';

const GRAPH_APPROVABLE = '11111111-1111-4111-8111-111111111111';
const GRAPH_READ_ONLY = '22222222-2222-4222-8222-222222222222';

describe('EvaluateCanonMetricTriggersAction (ADV-5)', () => {
    it('evaluates approvable graphs and skips read-only graphs in an all-graphs sweep', async () => {
        const caller = {
            ID: '33333333-3333-4333-8333-333333333333',
            Type: 'User',
            UserRoles: [],
        } as unknown as UserInfo;
        const sysUser = {
            ID: '44444444-4444-4444-8444-444444444444',
            Type: 'Owner',
            UserRoles: [],
        } as unknown as UserInfo;
        const mockProvider = {
            ProviderType: 'Database',
            EntityByName: () => undefined,
        } as unknown as IMetadataProvider;

        const gApprovable = { ID: GRAPH_APPROVABLE, Name: 'Approvable Graph' } as unknown as MJGraphEntity;
        const gReadOnly = { ID: GRAPH_READ_ONLY, Name: 'ReadOnly Graph' } as unknown as MJGraphEntity;

        const cfgSpy = vi.spyOn(GraphEngine.Instance, 'Config').mockResolvedValue();
        const resolveSpy = vi
            .spyOn(CanonGraphEngine.Instance, 'ResolveReadableActiveGraphs')
            .mockResolvedValue([gReadOnly, gApprovable]);
        const sysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(sysUser);
        const approveSpy = vi
            .spyOn(GraphEngine.Instance, 'CanUserApproveGraph')
            .mockImplementation(async (_u, gid) => gid === GRAPH_APPROVABLE);
        const getGraphSpy = vi
            .spyOn(GraphEngine.Instance, 'GetGraphForUser')
            .mockImplementation(async (ref) => (ref === GRAPH_APPROVABLE ? gApprovable : gReadOnly));
        const rvSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: async () => ({ Success: true, Results: [] }),
        } as unknown as RunView);

        try {
            const action = new EvaluateCanonMetricTriggersAction();
            const params = new RunActionParams();
            params.ContextUser = caller;
            params.Provider = mockProvider;
            params.Params = [
                { Name: 'GraphsEvaluatedCount', Value: null, Type: 'Output' },
                { Name: 'BreachedCount', Value: null, Type: 'Output' },
                { Name: 'RecoveredCount', Value: null, Type: 'Output' },
                { Name: 'ErrorCount', Value: null, Type: 'Output' },
                { Name: 'ResultsJSON', Value: null, Type: 'Output' },
            ];

            const res = await action.Run(params);
            expect(res.Success).toBe(true);
            const evaluatedCount = params.Params.find((p) => p.Name === 'GraphsEvaluatedCount')?.Value;
            expect(evaluatedCount).toBe(1);
            const resultsJson = params.Params.find((p) => p.Name === 'ResultsJSON')?.Value as string;
            const parsed = JSON.parse(resultsJson) as Array<{ GraphID: string }>;
            expect(parsed.map((r) => r.GraphID)).toEqual([GRAPH_APPROVABLE]);
        } finally {
            cfgSpy.mockRestore();
            resolveSpy.mockRestore();
            sysSpy.mockRestore();
            approveSpy.mockRestore();
            getGraphSpy.mockRestore();
            rvSpy.mockRestore();
        }
    });

    it('prefers params.Context.ScheduledJobRunID over explicit ScheduledJobRunID param and falls back to param when Context omits it', async () => {
        const owner = {
            ID: '55555555-5555-4555-8555-555555555555',
            Type: 'Owner',
            UserRoles: [],
        } as unknown as UserInfo;
        const mockProvider = {
            ProviderType: 'Database',
            EntityByName: () => undefined,
        } as unknown as IMetadataProvider;
        const gApprovable = { ID: GRAPH_APPROVABLE, Name: 'Approvable Graph' } as unknown as MJGraphEntity;
        const JOB_RUN_FROM_CTX = '66666666-6666-4666-8666-666666666666';
        const JOB_RUN_EXPLICIT = '77777777-7777-4777-8777-777777777777';

        const cfgSpy = vi.spyOn(GraphEngine.Instance, 'Config').mockResolvedValue();
        const resolveSpy = vi
            .spyOn(CanonGraphEngine.Instance, 'ResolveReadableActiveGraphs')
            .mockResolvedValue([gApprovable]);
        const sysSpy = vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(owner);
        const evalSpy = vi.spyOn(triggerService, 'EvaluateCanonMetricTriggersForGraph').mockResolvedValue({
            GraphID: GRAPH_APPROVABLE,
            GraphName: 'Approvable Graph',
            EvaluatedCount: 0,
            BreachedCount: 0,
            RecoveredCount: 0,
            ErrorCount: 0,
            Outcomes: [],
        });

        try {
            const action = new EvaluateCanonMetricTriggersAction();

            // 1. Scheduler path: ScheduledJobRunID passed via RunActionParams.Context
            const ctxParams = new RunActionParams();
            ctxParams.ContextUser = owner;
            ctxParams.Provider = mockProvider;
            ctxParams.Context = { ScheduledJobRunID: JOB_RUN_FROM_CTX, Heartbeat: () => {} };
            ctxParams.Params = [];
            const res1 = await action.Run(ctxParams);
            expect(res1.Success).toBe(true);
            expect(evalSpy).toHaveBeenCalledWith(
                expect.objectContaining({ GraphID: GRAPH_APPROVABLE, ScheduledJobRunID: JOB_RUN_FROM_CTX }),
                owner,
                mockProvider,
            );

            // 2. Trusted scheduler Context.ScheduledJobRunID takes precedence over explicit ScheduledJobRunID param
            evalSpy.mockClear();
            const explicitParams = new RunActionParams();
            explicitParams.ContextUser = owner;
            explicitParams.Provider = mockProvider;
            explicitParams.Context = { ScheduledJobRunID: JOB_RUN_FROM_CTX };
            explicitParams.Params = [{ Name: 'ScheduledJobRunID', Value: JOB_RUN_EXPLICIT, Type: 'Input' }];
            const res2 = await action.Run(explicitParams);
            expect(res2.Success).toBe(true);
            expect(evalSpy).toHaveBeenCalledWith(
                expect.objectContaining({ GraphID: GRAPH_APPROVABLE, ScheduledJobRunID: JOB_RUN_FROM_CTX }),
                owner,
                mockProvider,
            );

            // 3. Explicit ScheduledJobRunID param is used when Context omits ScheduledJobRunID
            evalSpy.mockClear();
            const paramOnly = new RunActionParams();
            paramOnly.ContextUser = owner;
            paramOnly.Provider = mockProvider;
            paramOnly.Params = [{ Name: 'ScheduledJobRunID', Value: JOB_RUN_EXPLICIT, Type: 'Input' }];
            const res3 = await action.Run(paramOnly);
            expect(res3.Success).toBe(true);
            expect(evalSpy).toHaveBeenCalledWith(
                expect.objectContaining({ GraphID: GRAPH_APPROVABLE, ScheduledJobRunID: JOB_RUN_EXPLICIT }),
                owner,
                mockProvider,
            );
        } finally {
            cfgSpy.mockRestore();
            resolveSpy.mockRestore();
            sysSpy.mockRestore();
            evalSpy.mockRestore();
        }
    });

    it('rejects non-UUID TriggerID and ScheduledJobRunID inputs with INVALID_PARAMETER before touching engines', async () => {
        const owner = {
            ID: '55555555-5555-4555-8555-555555555555',
            Type: 'Owner',
            UserRoles: [],
        } as unknown as UserInfo;
        const mockProvider = {
            ProviderType: 'Database',
            EntityByName: () => undefined,
        } as unknown as IMetadataProvider;
        const action = new EvaluateCanonMetricTriggersAction();

        const badTriggerParams = new RunActionParams();
        badTriggerParams.ContextUser = owner;
        badTriggerParams.Provider = mockProvider;
        badTriggerParams.Params = [{ Name: 'TriggerID', Value: 'not-a-uuid', Type: 'Input' }];
        const badTriggerRes = await action.Run(badTriggerParams);
        expect(badTriggerRes.Success).toBe(false);
        expect(badTriggerRes.ResultCode).toBe('INVALID_PARAMETER');

        const badJobRunParams = new RunActionParams();
        badJobRunParams.ContextUser = owner;
        badJobRunParams.Provider = mockProvider;
        badJobRunParams.Context = { ScheduledJobRunID: 'bad-context-uuid' };
        badJobRunParams.Params = [];
        const badJobRunRes = await action.Run(badJobRunParams);
        expect(badJobRunRes.Success).toBe(false);
        expect(badJobRunRes.ResultCode).toBe('INVALID_PARAMETER');
    });
});
