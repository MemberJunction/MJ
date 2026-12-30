import { afterEach, describe, expect, it, vi } from 'vitest';
import { type IMetadataProvider, UserInfo } from '@memberjunction/core';
import { ActionEngineServer } from '@memberjunction/actions';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import { AIPromptParams } from '@memberjunction/ai-core-plus';
import { AgentRunner, GetPromptUsagePolicy, SetPromptUsagePolicy } from '@memberjunction/ai-agents';
import { NotificationEngine } from '@memberjunction/notifications';
import { TemplateEngineServer } from '@memberjunction/templates';
import type {
    MJActionEntityExtended,
    MJScheduledJobEntity,
    MJScheduledJobRunEntity,
    MJUserRoutineEntity,
    MJUserRoutineRunEntity,
} from '@memberjunction/core-entities';
import type { ScheduledJobExecutionContext } from '../BaseScheduledJob.js';
import { UserRoutineDispatcherDriver } from '../drivers/UserRoutineDispatcherDriver.js';
import { ActionScheduledJobDriver } from '../drivers/ActionScheduledJobDriver.js';

describe('UserRoutineDispatcherDriver owner-scoped execution & provider threading', () => {
    const cacheHolder = globalThis as { ___SINGLETON__UserCache?: { Users: UserInfo[] } };
    const originalCache = cacheHolder.___SINGLETON__UserCache;

    afterEach(() => {
        cacheHolder.___SINGLETON__UserCache = originalCache;
        vi.restoreAllMocks();
    });

    const systemUser = new UserInfo(null, { ID: '11111111-1111-4111-8111-111111111111', IsActive: true, Type: 'Owner' });
    const routineOwner = new UserInfo(null, { ID: '22222222-2222-4222-8222-222222222222', IsActive: true, Type: 'User' });
    const inactiveOwner = new UserInfo(null, { ID: '33333333-3333-4333-8333-333333333333', IsActive: false, Type: 'User' });
    const actionID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const agentID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const promptID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

    function makeRoutine(
        ownerID: string,
        overrides?: Partial<MJUserRoutineEntity>
    ): MJUserRoutineEntity {
        return {
            ID: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
            Name: 'Daily Action Routine',
            UserID: ownerID,
            TargetType: 'Action',
            TargetID: actionID,
            StartingPayload: null,
            NotifyCondition: 'Never',
            LastResultHash: null,
            TotalRunCount: 0,
            Save: vi.fn().mockResolvedValue(true),
            GetAll: () => ({}),
            ...overrides,
        } as unknown as MJUserRoutineEntity;
    }

    function makeRunRow(): MJUserRoutineRunEntity {
        return {
            ID: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
            Status: 'Running',
            Save: vi.fn().mockResolvedValue(true),
            GetAll: () => ({}),
        } as unknown as MJUserRoutineRunEntity;
    }

    it('executes a user-owned action routine under the resolved active owner and context.Provider', async () => {
        cacheHolder.___SINGLETON__UserCache = { Users: [systemUser, routineOwner] };
        const driver = new UserRoutineDispatcherDriver();
        const runRow = makeRunRow();
        const provider = { GetEntityObject: vi.fn() } as unknown as IMetadataProvider;
        vi.spyOn(driver as unknown as { createRunRow: () => Promise<MJUserRoutineRunEntity> }, 'createRunRow').mockResolvedValue(runRow);
        vi.spyOn(driver as unknown as { finalizeRunRow: () => Promise<void> }, 'finalizeRunRow').mockResolvedValue();
        vi.spyOn(driver as unknown as { updateRoutineAfterRun: () => Promise<void> }, 'updateRoutineAfterRun').mockResolvedValue();

        const engine = ActionEngineServer.Instance;
        vi.spyOn(engine, 'Config').mockResolvedValue();
        vi.spyOn(engine, 'Actions', 'get').mockReturnValue([{ ID: actionID, Name: 'Sync' } as MJActionEntityExtended]);
        const authSpy = vi.spyOn(engine, 'CheckRunAuthorization').mockResolvedValue(null);
        const runSpy = vi.spyOn(engine, 'RunAction').mockResolvedValue({ Success: true, Message: 'Done', Params: [], RunParams: {} as never });

        const context: ScheduledJobExecutionContext = {
            Schedule: { ID: 'sched-1', Name: 'Routine Sweep' } as MJScheduledJobEntity,
            Run: { ID: 'run-1' } as MJScheduledJobRunEntity,
            ContextUser: systemUser,
            Provider: provider,
        };

        await (driver as unknown as { executeRoutine: (r: MJUserRoutineEntity, c: ScheduledJobExecutionContext) => Promise<unknown> })
            .executeRoutine(makeRoutine(routineOwner.ID), context);

        expect(authSpy).toHaveBeenCalledWith(expect.objectContaining({ ID: actionID }), { User: routineOwner, Provider: provider });
        expect(runSpy).toHaveBeenCalledWith(expect.objectContaining({ ContextUser: routineOwner, Provider: provider }));
    });

    it('refuses to execute AND skips notifications when owner resolution fails even with NotifyCondition=Always', async () => {
        cacheHolder.___SINGLETON__UserCache = { Users: [systemUser, inactiveOwner] };
        const driver = new UserRoutineDispatcherDriver();
        const runRow = makeRunRow();
        const finalizeSpy = vi.fn().mockImplementation(async (row: MJUserRoutineRunEntity) => {
            row.Status = 'Failed';
        });
        vi.spyOn(driver as unknown as { createRunRow: () => Promise<MJUserRoutineRunEntity> }, 'createRunRow').mockResolvedValue(runRow);
        vi.spyOn(driver as unknown as { finalizeRunRow: (...args: unknown[]) => Promise<void> }, 'finalizeRunRow').mockImplementation(finalizeSpy);
        vi.spyOn(driver as unknown as { updateRoutineAfterRun: () => Promise<void> }, 'updateRoutineAfterRun').mockResolvedValue();
        const notifySpy = vi.spyOn(driver as unknown as { sendRoutineNotifications: (...args: unknown[]) => Promise<boolean> }, 'sendRoutineNotifications');
        const renderSpy = vi.spyOn(TemplateEngineServer.Instance, 'RenderTemplate');

        const runSpy = vi.spyOn(ActionEngineServer.Instance, 'RunAction');
        const context: ScheduledJobExecutionContext = {
            Schedule: { ID: 'sched-1', Name: 'Routine Sweep' } as MJScheduledJobEntity,
            Run: { ID: 'run-1' } as MJScheduledJobRunEntity,
            ContextUser: systemUser,
        };

        const summary = await (driver as unknown as { executeRoutine: (r: MJUserRoutineEntity, c: ScheduledJobExecutionContext) => Promise<{ Notified: boolean }> })
            .executeRoutine(makeRoutine(inactiveOwner.ID, { NotifyCondition: 'Always' }), context);

        expect(runSpy).not.toHaveBeenCalled();
        expect(notifySpy).not.toHaveBeenCalled();
        expect(renderSpy).not.toHaveBeenCalled();
        expect(summary.Notified).toBe(false);
        expect(finalizeSpy).toHaveBeenCalledWith(runRow, expect.objectContaining({ Success: false, ErrorMessage: expect.stringMatching(/inactive/) }), expect.any(String), expect.any(String));
    });

    it('threads context.Provider through Agent and Prompt targets including params.provider for prompt-run persistence', async () => {
        cacheHolder.___SINGLETON__UserCache = { Users: [systemUser, routineOwner] };
        const driver = new UserRoutineDispatcherDriver();
        const runRow = makeRunRow();
        const loadedAgent = { ID: agentID, Name: 'TestAgent', Load: vi.fn().mockResolvedValue(true) };
        const loadedPrompt = { ID: promptID, Name: 'TestPrompt', Load: vi.fn().mockResolvedValue(true) };
        const promptRunEntity = { ID: 'pr-1', NewRecord: vi.fn(), Save: vi.fn().mockResolvedValue(true) };
        const getEntitySpy = vi.fn().mockImplementation(async (name: string) => {
            if (name === 'MJ: AI Agents') return loadedAgent;
            if (name === 'MJ: AI Prompts') return loadedPrompt;
            if (name === 'MJ: AI Prompt Runs') return promptRunEntity;
            return runRow;
        });
        const distinctProvider = { GetEntityObject: getEntitySpy } as unknown as IMetadataProvider;

        vi.spyOn(driver as unknown as { createRunRow: () => Promise<MJUserRoutineRunEntity> }, 'createRunRow').mockResolvedValue(runRow);
        vi.spyOn(driver as unknown as { finalizeRunRow: () => Promise<void> }, 'finalizeRunRow').mockResolvedValue();
        vi.spyOn(driver as unknown as { updateRoutineAfterRun: () => Promise<void> }, 'updateRoutineAfterRun').mockResolvedValue();
        const convSpy = vi.spyOn(driver, 'EnsureRoutineConversation').mockResolvedValue(null);
        const runAgentSpy = vi.spyOn(AgentRunner.prototype, 'RunAgent').mockResolvedValue({ success: true, payload: { ok: true } } as never);

        const context: ScheduledJobExecutionContext = {
            Schedule: { ID: 'sched-1', Name: 'Routine Sweep' } as MJScheduledJobEntity,
            Run: { ID: 'run-1' } as MJScheduledJobRunEntity,
            ContextUser: systemUser,
            Provider: distinctProvider,
        };

        await (driver as unknown as { executeRoutine: (r: MJUserRoutineEntity, c: ScheduledJobExecutionContext) => Promise<unknown> })
            .executeRoutine(makeRoutine(routineOwner.ID, { TargetType: 'Agent', TargetID: agentID }), context);
        expect(getEntitySpy).toHaveBeenCalledWith('MJ: AI Agents', routineOwner);
        expect(convSpy).toHaveBeenCalledWith(expect.anything(), routineOwner, distinctProvider);
        expect(runAgentSpy).toHaveBeenCalledTimes(1);

        const prevPolicy = GetPromptUsagePolicy();
        const reserveSpy = vi.fn().mockResolvedValue({ Complete: vi.fn().mockResolvedValue(undefined), Release: vi.fn().mockResolvedValue(undefined) });
        let capturedPromptRunnerProvider: IMetadataProvider | undefined;
        let capturedPromptParams: AIPromptParams | undefined;
        let capturedRunner: AIPromptRunner | undefined;
        const execPromptSpy = vi.spyOn(AIPromptRunner.prototype, 'ExecutePrompt').mockImplementation(async function (this: AIPromptRunner, p: AIPromptParams) {
            capturedRunner = this;
            capturedPromptRunnerProvider = this.Provider;
            capturedPromptParams = p;
            return { success: true, rawResult: 'ok' } as never;
        });

        SetPromptUsagePolicy({ Reserve: reserveSpy });
        try {
            await (driver as unknown as { executeRoutine: (r: MJUserRoutineEntity, c: ScheduledJobExecutionContext) => Promise<unknown> })
                .executeRoutine(makeRoutine(routineOwner.ID, { TargetType: 'Prompt', TargetID: promptID }), context);
            expect(getEntitySpy).toHaveBeenCalledWith('MJ: AI Prompts', routineOwner);
            // Invoke the real AIPromptRunner.createPromptRun with captured params to verify prompt-run entity creation uses distinctProvider
            expect(capturedRunner).toBeDefined();
            expect(capturedPromptParams).toBeDefined();
            await (capturedRunner as unknown as {
                createPromptRun: (
                    prompt: { ID: string },
                    model: { ID: string; ModelVendors: unknown[] },
                    params: AIPromptParams,
                    systemPromptText: string,
                    startTime: Date
                ) => Promise<unknown>;
            }).createPromptRun({ ID: promptID }, { ID: 'model-1', ModelVendors: [] }, capturedPromptParams!, 'system prompt', new Date());
            await capturedRunner!.WaitForPendingPromptRunSaves();
            expect(getEntitySpy).toHaveBeenCalledWith('MJ: AI Prompt Runs', routineOwner);
            expect(reserveSpy).toHaveBeenCalledWith(expect.objectContaining({ User: routineOwner, Provider: distinctProvider }));
            expect(execPromptSpy).toHaveBeenCalledTimes(1);
            expect(capturedPromptRunnerProvider).toBe(distinctProvider);
            expect(capturedPromptParams?.provider).toBe(distinctProvider);
        } finally {
            SetPromptUsagePolicy(prevPolicy);
        }
    });

    it('threads context.Provider through BOTH normal NotificationEngine delivery and raw fallback delivery', async () => {
        const driver = new UserRoutineDispatcherDriver();
        const routine = makeRoutine(routineOwner.ID);
        const runRow = makeRunRow();
        const notifEntity = { ID: 'notif-1', NewRecord: vi.fn(), Save: vi.fn().mockResolvedValue(true) };
        const distinctProvider = { GetEntityObject: vi.fn().mockResolvedValue(notifEntity) } as unknown as IMetadataProvider;

        const configSpy = vi.spyOn(NotificationEngine.Instance, 'Config').mockResolvedValue();
        const sendSpy = vi.spyOn(NotificationEngine.Instance, 'SendNotification').mockResolvedValue({
            success: true,
            deliveryChannels: { inApp: true, email: false, sms: false },
            inAppNotificationId: 'notif-normal',
        });

        const deliverInApp = (driver as unknown as {
            deliverInApp: (
                userId: string,
                title: string,
                message: string,
                r: MJUserRoutineEntity,
                run: MJUserRoutineRunEntity,
                user: UserInfo,
                provider?: IMetadataProvider
            ) => Promise<boolean>;
        }).deliverInApp.bind(driver);

        // Normal NotificationEngine path
        const deliveredNormal = await deliverInApp(routineOwner.ID, 'Title', 'Body', routine, runRow, routineOwner, distinctProvider);
        expect(deliveredNormal).toBe(true);
        expect(configSpy).toHaveBeenCalledWith(false, routineOwner, distinctProvider);
        expect(sendSpy).toHaveBeenCalledWith(expect.objectContaining({ userId: routineOwner.ID }), routineOwner, distinctProvider);
        expect(distinctProvider.GetEntityObject).not.toHaveBeenCalled();

        // Fallback path when NotificationEngine fails
        sendSpy.mockResolvedValueOnce({
            success: false,
            deliveryChannels: { inApp: false, email: false, sms: false },
            errors: ['Notification type not seeded'],
        });
        const deliveredFallback = await deliverInApp(routineOwner.ID, 'Title', 'Body', routine, runRow, routineOwner, distinctProvider);
        expect(deliveredFallback).toBe(true);
        expect(distinctProvider.GetEntityObject).toHaveBeenCalledWith('MJ: User Notifications', routineOwner);
    });

    it('threads context.Provider into ActionScheduledJobDriver SQL Statement param execution', async () => {
        cacheHolder.___SINGLETON__UserCache = { Users: [systemUser, routineOwner] };
        const driver = new ActionScheduledJobDriver();
        const executeSQLSpy = vi.fn().mockResolvedValue([{ Val: 42 }]);
        const distinctProvider = { ExecuteSQL: executeSQLSpy } as unknown as IMetadataProvider;

        const engine = ActionEngineServer.Instance;
        vi.spyOn(engine, 'Config').mockResolvedValue();
        vi.spyOn(engine, 'Actions', 'get').mockReturnValue([{ ID: actionID, Name: 'SqlParamAction' } as MJActionEntityExtended]);
        vi.spyOn(engine, 'ActionParams', 'get').mockReturnValue([{ ID: 'p-1', Name: 'Rows', Type: 'Input' } as never]);
        vi.spyOn(engine, 'CheckRunAuthorization').mockResolvedValue(null);
        const runSpy = vi.spyOn(engine, 'RunAction').mockResolvedValue({ Success: true, Message: 'ok', Params: [], RunParams: {} as never });

        await driver.Execute({
            Schedule: {
                ID: 'sched-sql',
                Name: 'SQL Param Job',
                OwnerUserID: routineOwner.ID,
                Configuration: JSON.stringify({
                    ActionID: actionID,
                    Params: [{ ActionParamID: 'p-1', ValueType: 'SQL Statement', Value: 'SELECT 42 AS Val' }],
                }),
            } as MJScheduledJobEntity,
            Run: { ID: 'run-sql' } as MJScheduledJobRunEntity,
            ContextUser: systemUser,
            Provider: distinctProvider,
        });

        expect(executeSQLSpy).toHaveBeenCalledWith('SELECT 42 AS Val');
        expect(runSpy).toHaveBeenCalledWith(expect.objectContaining({ ContextUser: routineOwner, Provider: distinctProvider }));
    });
});
