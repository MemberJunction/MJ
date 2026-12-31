import { afterEach, describe, expect, it, vi } from 'vitest';
import * as core from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';
import { type ActionResultSimple, type MJActionEntityExtended, type RunActionParams } from '@memberjunction/actions-base';
import { ActionEngineServer, ENGINE_RESULT_CODES } from '../generic/ActionEngine';
import { BaseAction } from '../generic/BaseAction';
import { RegisterObjectiveProgressAction } from '../generic/ObjectiveProgressPolicy';
import {
    EntityActionInvocationMultipleRecords,
    EntityActionInvocationSingleRecord,
} from '../entity-actions/EntityActionInvocationTypes';

function authorizedEngine(): ActionEngineServer {
    const engine = new ActionEngineServer();
    engine.SetExecutionPolicy({ Check: async () => null });
    // These tests supply the trusted action fixture directly and exercise the subsequent gates.
    Object.defineProperty(engine, 'resolveExecutionAction', { configurable: true, value: async (action: MJActionEntityExtended) => action });
    return engine;
}

const CLAIRE_USER = {
    ID: 'ac120000-0000-4000-8000-000000000001',
    Name: 'Claire Dubois',
    Email: 'claire.dubois@cheese-federation.org',
} as unknown as core.UserInfo;

describe('Round 12/13 Actions/Engine Active-only & pre-dispatch abort hardening (Opus M7, Astra R13-H11 & M14)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('Opus M7: ActionEngineServer.RunAction logs a warning via LogErrorEx when refusing a non-Active action', async () => {
        const logExSpy = vi.spyOn(core, 'LogErrorEx').mockImplementation(() => undefined);
        const pendingAction = {
            ID: 'ac120000-0000-4000-8000-000000001001',
            Name: 'ICF Pending Validation Action',
            Status: 'Pending',
            DriverClass: 'ICFPendingValidationAction',
            Type: 'Custom',
            Params: [],
            ResultCodes: [],
        } as unknown as MJActionEntityExtended;

        const res = await ActionEngineServer.Instance.RunAction({
            Action: pendingAction,
            Provider: {} as RunActionParams['Provider'],
            ContextUser: CLAIRE_USER,
            Filters: [],
            Params: [],
        });
        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('ACTION_NOT_ACTIVE');
        expect(res.PreDispatchAborted).toBe(true);
        expect(logExSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                severity: 'warning',
                category: 'ActionEngine',
                message: expect.stringMatching(/refused execution|Pending/i),
            }),
        );
    });

    it.each<[string, string | null | undefined]>([
        ['missing', undefined],
        ['null', null],
        ['empty string', ''],
    ])('Astra R13-M14: ActionEngineServer.RunAction refuses an action with %s Status', async (_label, statusVal) => {
        const logExSpy = vi.spyOn(core, 'LogErrorEx').mockImplementation(() => undefined);
        const badAction = {
            ID: 'ac120000-0000-4000-8000-000000001099',
            Name: 'ICF Uninitialized Status Action',
            Status: statusVal,
            DriverClass: 'ICFUninitializedStatusAction',
            Type: 'Custom',
            Params: [],
            ResultCodes: [],
        } as unknown as MJActionEntityExtended;

        const res = await ActionEngineServer.Instance.RunAction({
            Action: badAction,
            Provider: {} as RunActionParams['Provider'],
            ContextUser: CLAIRE_USER,
            Filters: [],
            Params: [],
        });
        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('ACTION_NOT_ACTIVE');
        expect(res.PreDispatchAborted).toBe(true);
        expect(logExSpy).toHaveBeenCalled();
    });

    it('Opus M7 + Astra R13-M14: EntityActionInvocationSingleRecord & MultipleRecords skip bindings whose target action is Pending or missing Status', async () => {
        const logExSpy = vi.spyOn(core, 'LogErrorEx').mockImplementation(() => undefined);
        vi.spyOn(ActionEngineServer.Instance, 'Config').mockResolvedValue(undefined);
        const runActionSpy = vi.spyOn(ActionEngineServer.Instance, 'RunAction');
        const pendingActionId = 'ac120000-0000-4000-8000-000000002001';
        const missingStatusActionId = 'ac120000-0000-4000-8000-000000002003';
        vi.spyOn(ActionEngineServer.Instance, 'Actions', 'get').mockReturnValue([
            {
                ID: pendingActionId,
                Name: 'ICF Draft Entity Validate Hook',
                Status: 'Pending',
                Params: [],
            } as unknown as MJActionEntityExtended,
            {
                ID: missingStatusActionId,
                Name: 'ICF Blank Status Entity Hook',
                Status: '',
                Params: [],
            } as unknown as MJActionEntityExtended,
        ]);

        const singleInvocation = new EntityActionInvocationSingleRecord();
        const resultPending = await singleInvocation.InvokeAction({
            EntityAction: {
                ID: 'ac120000-0000-4000-8000-000000002002',
                ActionID: pendingActionId,
                Entity: 'MJ: AI Agent Notes',
                Status: 'Active',
                Params: [],
                Filters: [],
            } as never,
            InvocationType: { Name: 'Validate' } as never,
            EntityObject: { ID: 'note-1', GetAll: () => ({ ID: 'note-1' }) } as never,
            ContextUser: CLAIRE_USER,
        });
        expect(resultPending).toBeNull();

        const resultBlankSingle = await singleInvocation.InvokeAction({
            EntityAction: {
                ID: 'ac120000-0000-4000-8000-000000002004',
                ActionID: missingStatusActionId,
                Entity: 'MJ: AI Agent Notes',
                Status: 'Active',
                Params: [],
                Filters: [],
            } as never,
            InvocationType: { Name: 'Validate' } as never,
            EntityObject: { ID: 'note-1', GetAll: () => ({ ID: 'note-1' }) } as never,
            ContextUser: CLAIRE_USER,
        });
        expect(resultBlankSingle).toBeNull();

        const multiInvocation = new EntityActionInvocationMultipleRecords();
        const resultBlankMulti = await multiInvocation.InvokeAction({
            EntityAction: {
                ID: 'ac120000-0000-4000-8000-000000002005',
                ActionID: missingStatusActionId,
                Entity: 'MJ: AI Agent Notes',
                Status: 'Active',
                Params: [],
                Filters: [],
            } as never,
            InvocationType: { Name: 'List' } as never,
            ListID: 'ac120000-0000-4000-8000-000000002006',
            ContextUser: CLAIRE_USER,
        });
        expect(resultBlankMulti).toBeNull();
        expect(runActionSpy).not.toHaveBeenCalled();
        expect(logExSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                severity: 'warning',
                category: 'EntityAction',
                message: expect.stringMatching(/skipping bound action|Pending|missing/i),
            }),
        );
    });

    it('Astra R13-H11: aborting while StartActionLog is suspended returns ABORTED with PreDispatchAborted=true and NEVER invokes the action driver', async () => {
        let driverRunCount = 0;
        class SideEffectProbeAction extends BaseAction {
            protected async InternalRunAction(_params: RunActionParams): Promise<ActionResultSimple> {
                driverRunCount++;
                return { Success: true, ResultCode: 'SUCCESS', Message: 'should not run' };
            }
        }

        const engine = authorizedEngine();
        let logEntered!: () => void;
        const logEnteredPromise = new Promise<void>((resolve) => {
            logEntered = resolve;
        });
        let releaseLog!: () => void;
        const logGate = new Promise<void>((resolve) => {
            releaseLog = resolve;
        });
        vi.spyOn(engine as unknown as { StartActionLog: () => Promise<unknown> }, 'StartActionLog').mockImplementation(
            async () => {
                logEntered();
                await logGate;
                return { ID: 'log-pre-abort', IsSaved: true, LatestResult: { Success: true }, Save: vi.fn().mockResolvedValue(true) };
            },
        );
        vi.spyOn(engine as unknown as { StartAndEndActionLog: () => Promise<unknown> }, 'StartAndEndActionLog').mockResolvedValue({
            ID: 'log-aborted',
        });
        vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockReturnValue(new SideEffectProbeAction());

        const ac = new AbortController();
        const runPromise = engine.RunAction({
            Action: {
                ID: 'ac120000-0000-4000-8000-000000003001',
                Name: 'ICF Delayed Log Action',
                DriverClass: 'SideEffectProbeAction',
                Type: 'Custom',
                Status: 'Active',
            } as unknown as MJActionEntityExtended,
            Provider: {} as RunActionParams['Provider'],
            ContextUser: CLAIRE_USER,
            Filters: [],
            Params: [],
            SkipActionLog: false,
            AbortSignal: ac.signal,
        });

        await logEnteredPromise;
        ac.abort('cancelled during action log setup');
        const result = await runPromise;

        // Release StartActionLog AFTER RunAction already returned and verify InternalRunAction
        // does NOT continue into the driver even though RunActionWithTimeout restored params.AbortSignal.
        releaseLog();
        await new Promise((resolve) => setTimeout(resolve, 20));

        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe(ENGINE_RESULT_CODES.Aborted);
        expect(result.PreDispatchAborted).toBe(true);
        expect(driverRunCount).toBe(0);
    });

    it('Astra R13-H11: timing out while StartActionLog is suspended returns TIMEOUT with PreDispatchAborted=true and NEVER invokes the action driver', async () => {
        let driverRunCount = 0;
        class SideEffectProbeAction extends BaseAction {
            protected async InternalRunAction(_params: RunActionParams): Promise<ActionResultSimple> {
                driverRunCount++;
                return { Success: true, ResultCode: 'SUCCESS', Message: 'should not run after timeout' };
            }
        }

        const engine = authorizedEngine();
        let releaseLog!: () => void;
        const logGate = new Promise<void>((resolve) => {
            releaseLog = resolve;
        });
        vi.spyOn(engine as unknown as { StartActionLog: () => Promise<unknown> }, 'StartActionLog').mockImplementation(
            async () => {
                await logGate;
                return { ID: 'log-pre-timeout', IsSaved: true, LatestResult: { Success: true }, Save: vi.fn().mockResolvedValue(true) };
            },
        );
        vi.spyOn(engine as unknown as { StartAndEndActionLog: () => Promise<unknown> }, 'StartAndEndActionLog').mockResolvedValue({
            ID: 'log-timeout',
        });
        vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockReturnValue(new SideEffectProbeAction());

        const result = await engine.RunAction({
            Action: {
                ID: 'ac120000-0000-4000-8000-000000003002',
                Name: 'ICF Slow Log Timeout Action',
                DriverClass: 'SideEffectProbeAction',
                Type: 'Custom',
                Status: 'Active',
                MaxExecutionTimeMS: 25,
            } as unknown as MJActionEntityExtended,
            Provider: {} as RunActionParams['Provider'],
            ContextUser: CLAIRE_USER,
            Filters: [],
            Params: [],
            SkipActionLog: false,
        });

        releaseLog();
        await new Promise((resolve) => setTimeout(resolve, 25));

        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe(ENGINE_RESULT_CODES.Timeout);
        expect(result.PreDispatchAborted).toBe(true);
        expect(driverRunCount).toBe(0);
    });

    it('Astra R13-H11: aborting AFTER the action driver has started reports PreDispatchAborted=false', async () => {
        let driverStarted!: () => void;
        const startedPromise = new Promise<void>((resolve) => {
            driverStarted = resolve;
        });
        let finishDriver!: () => void;
        const finishPromise = new Promise<void>((resolve) => {
            finishDriver = resolve;
        });

        class InFlightAction extends BaseAction {
            protected async InternalRunAction(_params: RunActionParams): Promise<ActionResultSimple> {
                driverStarted();
                await finishPromise;
                return { Success: true, ResultCode: 'SUCCESS', Message: 'finished late' };
            }
        }

        const engine = authorizedEngine();
        vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockReturnValue(new InFlightAction());

        const ac = new AbortController();
        const runPromise = engine.RunAction({
            Action: {
                ID: 'ac120000-0000-4000-8000-000000003003',
                Name: 'ICF In-Flight Abort Action',
                DriverClass: 'InFlightAction',
                Type: 'Custom',
                Status: 'Active',
            } as unknown as MJActionEntityExtended,
            Provider: {} as RunActionParams['Provider'],
            ContextUser: CLAIRE_USER,
            Filters: [],
            Params: [],
            SkipActionLog: true,
            AbortSignal: ac.signal,
        });

        await startedPromise;
        ac.abort('cancelled after driver started');
        const result = await runPromise;
        finishDriver();

        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe(ENGINE_RESULT_CODES.Aborted);
        expect(result.PreDispatchAborted).toBe(false);
    });

    it('Astra R14-H10: timed-out action keeps its dedicated driverParams.AbortSignal permanently aborted even after RunAction restores caller params.AbortSignal', async () => {
        let prepEntered!: () => void;
        const prepEnteredPromise = new Promise<void>((resolve) => {
            prepEntered = resolve;
        });
        let finishPrep!: () => void;
        const finishPrepPromise = new Promise<void>((resolve) => {
            finishPrep = resolve;
        });
        let postPrepSignalAborted: boolean | undefined;
        let paidStepExecuted = false;

        class DelayedPrepAction extends BaseAction {
            protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
                prepEntered();
                await finishPrepPromise;
                postPrepSignalAborted = params.AbortSignal?.aborted;
                if (params.AbortSignal?.aborted) {
                    return { Success: false, ResultCode: 'ABORTED', Message: 'aborted after prep' };
                }
                paidStepExecuted = true;
                return { Success: true, ResultCode: 'SUCCESS', Message: 'should not reach paid step' };
            }
        }

        const engine = authorizedEngine();
        vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockReturnValue(new DelayedPrepAction());

        const callerParams: RunActionParams = {
            Action: {
                ID: 'ac120000-0000-4000-8000-000000003004',
                Name: 'ICF Timeout Delayed Prep Action',
                DriverClass: 'DelayedPrepAction',
                Type: 'Custom',
                Status: 'Active',
                MaxExecutionTimeMS: 25,
            } as unknown as MJActionEntityExtended,
            Provider: {} as RunActionParams['Provider'],
            ContextUser: CLAIRE_USER,
            Filters: [],
            Params: [],
            SkipActionLog: true,
        };

        const runPromise = engine.RunAction(callerParams);
        await prepEnteredPromise;
        const result = await runPromise;
        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe(ENGINE_RESULT_CODES.Timeout);
        expect(callerParams.AbortSignal).toBeUndefined();

        finishPrep();
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(postPrepSignalAborted).toBe(true);
        expect(paidStepExecuted).toBe(false);
    });

    it('Round 14 regression: real RunAction preserves single BaseAction instantiation AND ReportObjectiveProgress through driverParams', async () => {
        const progressActionId = 'ac120000-0000-4000-8000-000000003005';
        RegisterObjectiveProgressAction(progressActionId, { InactivityTimeoutMs: 60_000 });
        let reportedMilestone = false;

        class ProgressProbeAction extends BaseAction {
            protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
                reportedMilestone = this.ReportObjectiveProgress(params, 'icf-batch-slice-1');
                return { Success: true, ResultCode: 'SUCCESS', Message: 'ok' };
            }
        }

        const engine = authorizedEngine();
        const createSpy = vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockReturnValue(new ProgressProbeAction());

        const res = await engine.RunAction({
            Action: {
                ID: progressActionId,
                Name: 'ICF Progress Probe Action',
                DriverClass: 'ProgressProbeAction',
                Type: 'Custom',
                Status: 'Active',
                MaxExecutionTimeMS: null,
            } as unknown as MJActionEntityExtended,
            Provider: {} as RunActionParams['Provider'],
            ContextUser: CLAIRE_USER,
            Filters: [],
            Params: [],
            SkipActionLog: true,
        });

        expect(res.Success).toBe(true);
        expect(reportedMilestone).toBe(true);
        expect(createSpy).toHaveBeenCalledTimes(1);
    });

    it('Astra R15-M24: DeclaresExplicitLaunchBoundary keeps PreDispatchAborted=true before MarkLaunchStarted and flips to false after MarkLaunchStarted', async () => {
        let prepEntered!: () => void;
        const prepPromise = new Promise<void>((resolve) => {
            prepEntered = resolve;
        });
        let releasePrep!: () => void;
        const releasePrepPromise = new Promise<void>((resolve) => {
            releasePrep = resolve;
        });
        let postLaunchEntered!: () => void;
        const postLaunchPromise = new Promise<void>((resolve) => {
            postLaunchEntered = resolve;
        });
        let releasePostLaunch!: () => void;
        const releasePostLaunchPromise = new Promise<void>((resolve) => {
            releasePostLaunch = resolve;
        });
        let launchedFlag = false;

        class ExplicitLaunchAction extends BaseAction {
            public override get DeclaresExplicitLaunchBoundary(): boolean {
                return true;
            }
            protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
                const mode = params.Params.find((p) => p.Name === 'Mode')?.Value;
                if (mode === 'pre-launch') {
                    prepEntered();
                    await releasePrepPromise;
                    if (params.AbortSignal?.aborted) {
                        return { Success: false, ResultCode: 'ABORTED', PreDispatchAborted: true, Message: 'pre-launch aborted' };
                    }
                    this.MarkLaunchStarted(params);
                    launchedFlag = true;
                    return { Success: true, ResultCode: 'SUCCESS', Message: 'ok' };
                }
                this.MarkLaunchStarted(params);
                postLaunchEntered();
                await releasePostLaunchPromise;
                return { Success: true, ResultCode: 'SUCCESS', Message: 'ok' };
            }
        }

        const engine = authorizedEngine();
        vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockReturnValue(new ExplicitLaunchAction());

        // Case 1: Abort while suspended BEFORE MarkLaunchStarted -> PreDispatchAborted=true!
        const acPre = new AbortController();
        const preRun = engine.RunAction({
            Action: {
                ID: 'ac150000-0000-4000-8000-000000003006',
                Name: 'ICF Explicit Launch Action',
                DriverClass: 'ExplicitLaunchAction',
                Type: 'Custom',
                Status: 'Active',
            } as unknown as MJActionEntityExtended,
            Provider: {} as RunActionParams['Provider'],
            ContextUser: CLAIRE_USER,
            Filters: [],
            Params: [{ Name: 'Mode', Type: 'Input', Value: 'pre-launch' }],
            SkipActionLog: true,
            AbortSignal: acPre.signal,
        });
        await prepPromise;
        acPre.abort('aborted during pre-launch resolution');
        const preResult = await preRun;
        releasePrep();
        await new Promise((r) => setTimeout(r, 15));
        expect(preResult.Success).toBe(false);
        expect(preResult.ResultCode).toBe(ENGINE_RESULT_CODES.Aborted);
        expect(preResult.PreDispatchAborted).toBe(true);
        expect(launchedFlag).toBe(false);

        // Case 2: Abort AFTER MarkLaunchStarted -> PreDispatchAborted=false (conservative)!
        const acPost = new AbortController();
        const postRun = engine.RunAction({
            Action: {
                ID: 'ac150000-0000-4000-8000-000000003006',
                Name: 'ICF Explicit Launch Action',
                DriverClass: 'ExplicitLaunchAction',
                Type: 'Custom',
                Status: 'Active',
            } as unknown as MJActionEntityExtended,
            Provider: {} as RunActionParams['Provider'],
            ContextUser: CLAIRE_USER,
            Filters: [],
            Params: [{ Name: 'Mode', Type: 'Input', Value: 'post-launch' }],
            SkipActionLog: true,
            AbortSignal: acPost.signal,
        });
        await postLaunchPromise;
        acPost.abort('aborted after launch');
        const postResult = await postRun;
        releasePostLaunch();
        expect(postResult.Success).toBe(false);
        expect(postResult.ResultCode).toBe(ENGINE_RESULT_CODES.Aborted);
        expect(postResult.PreDispatchAborted).toBe(false);
    });
});
