import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MJGlobal } from '@memberjunction/global';
import {
    ActionParam,
    ActionResultSimple,
    RunActionParams,
    RuntimeActionBridgeBuilder,
    RuntimeActionBridgeContext,
} from '@memberjunction/actions-base';
import { BridgeHandlerMap, CodeExecutionParams, CodeExecutionResult, CodeExecutionService } from '@memberjunction/code-execution';
import { UserInfo } from '@memberjunction/core';
import { ExecuteCodeAction } from '../custom/code-execution/execute-code.action';
import { ExecuteCodeServiceProvider } from '../custom/code-execution/execute-code-service-provider';

class TestableExecuteCodeAction extends ExecuteCodeAction {
    public RunInternal(params: RunActionParams): Promise<ActionResultSimple> {
        return this.InternalRunAction(params);
    }
}

class StubBridgeBuilder extends RuntimeActionBridgeBuilder {
    public readonly BuildHandlersSpy = vi.fn<(context: RuntimeActionBridgeContext) => BridgeHandlerMap>();

    constructor(private readonly handlers: BridgeHandlerMap, private readonly preamble = '/* bridge preamble */') {
        super();
        this.BuildHandlersSpy.mockReturnValue(handlers);
    }

    public override BuildHandlers(context: RuntimeActionBridgeContext): BridgeHandlerMap {
        return this.BuildHandlersSpy(context);
    }

    public override GetPreamble(): string {
        return this.preamble;
    }
}

function makeRunActionParams(
    inputParams: ActionParam[],
    overrides: Partial<RunActionParams> = {},
): RunActionParams {
    const params = new RunActionParams();
    params.Params = inputParams;
    if (overrides.ContextUser !== undefined) {
        params.ContextUser = overrides.ContextUser;
    }
    if (overrides.AbortSignal !== undefined) {
        params.AbortSignal = overrides.AbortSignal;
    }
    if (overrides.Action !== undefined) {
        params.Action = overrides.Action;
    }
    return params;
}

describe('ExecuteCodeAction governed RuntimeActionBridge wiring', () => {
    let executeSpy: ReturnType<typeof vi.fn<(params: CodeExecutionParams) => Promise<CodeExecutionResult>>>;
    let fakeService: CodeExecutionService;

    beforeEach(() => {
        fakeService = new CodeExecutionService({ poolSize: 1 });
        executeSpy = vi.fn(async (): Promise<CodeExecutionResult> => ({
            success: true,
            output: { total: 42 },
            logs: [],
            executionTimeMs: 5,
        }));
        vi.spyOn(fakeService, 'execute').mockImplementation(executeSpy);
        vi.spyOn(ExecuteCodeServiceProvider.Instance, 'GetService').mockReturnValue(fakeService);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('runs pure JS without bridge handlers when enableBridge is omitted/false', async () => {
        const action = new TestableExecuteCodeAction();
        const params = makeRunActionParams([
            { Name: 'code', Type: 'Input', Value: 'output = 1 + 1;' },
        ]);

        const res = await action.RunInternal(params);
        expect(res.Success).toBe(true);
        expect(executeSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                code: 'output = 1 + 1;',
                language: 'javascript',
            }),
        );
        expect(executeSpy.mock.calls[0][0].bridgeHandlers).toBeUndefined();
    });

    it('validates language and language/bridge combinations explicitly', async () => {
        const action = new TestableExecuteCodeAction();

        const unsupportedLang = await action.RunInternal(
            makeRunActionParams([
                { Name: 'code', Type: 'Input', Value: 'print(1)' },
                { Name: 'language', Type: 'Input', Value: 'ruby' },
            ]),
        );
        expect(unsupportedLang.Success).toBe(false);
        expect(unsupportedLang.ResultCode).toBe('UNSUPPORTED_LANGUAGE');
        expect(executeSpy).not.toHaveBeenCalled();

        const unsupportedBridgeCombo = await action.RunInternal(
            makeRunActionParams([
                { Name: 'code', Type: 'Input', Value: 'print(1)' },
                { Name: 'language', Type: 'Input', Value: 'python' },
                { Name: 'enableBridge', Type: 'Input', Value: true },
            ]),
        );
        expect(unsupportedBridgeCombo.Success).toBe(false);
        expect(unsupportedBridgeCombo.ResultCode).toBe('UNSUPPORTED_BRIDGE_LANGUAGE');
        expect(executeSpy).not.toHaveBeenCalled();
    });

    it('fails closed with MISSING_CONTEXT_USER when enableBridge=true without ContextUser', async () => {
        const action = new TestableExecuteCodeAction();
        const params = makeRunActionParams([
            { Name: 'code', Type: 'Input', Value: 'output = await utilities.rv.RunView({});' },
            { Name: 'enableBridge', Type: 'Input', Value: true },
        ]);

        const res = await action.RunInternal(params);
        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('MISSING_CONTEXT_USER');
        expect(executeSpy).not.toHaveBeenCalled();
    });

    it('wires RuntimeActionBridgeBuilder handlers, preamble, and AbortSignal under ContextUser when enableBridge=true', async () => {
        const fakeHandlers: BridgeHandlerMap = { 'rv.RunView': vi.fn() };
        const stubBuilder = new StubBridgeBuilder(fakeHandlers);
        vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockReturnValue(stubBuilder);

        const controller = new AbortController();
        const contextUser = new UserInfo(undefined, { ID: 'user-123', Email: 'analyst@example.com' });
        const action = new TestableExecuteCodeAction();
        const params = makeRunActionParams(
            [
                { Name: 'code', Type: 'Input', Value: 'output = await utilities.rv.RunView({ EntityName: "Users" });' },
                { Name: 'enableBridge', Type: 'Input', Value: 'true' },
                { Name: 'allowedEntities', Type: 'Input', Value: '["Users","MJ: AI Models"]' },
                { Name: 'maxBridgeCalls', Type: 'Input', Value: 25 },
            ],
            { ContextUser: contextUser, AbortSignal: controller.signal },
        );

        const res = await action.RunInternal(params);
        expect(res.Success).toBe(true);
        expect(stubBuilder.BuildHandlersSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                contextUser,
                abortSignal: controller.signal,
                config: {
                    permissions: {
                        allowedEntities: [
                            { id: 'Users', name: 'Users' },
                            { id: 'MJ: AI Models', name: 'MJ: AI Models' },
                        ],
                        allowedActions: [],
                        allowedAgents: [],
                        allowAnyEntity: false,
                    },
                    limits: { maxBridgeCalls: 25 },
                },
            }),
        );
        expect(executeSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                code: '/* bridge preamble */\noutput = await utilities.rv.RunView({ EntityName: "Users" });',
                bridgeHandlers: fakeHandlers,
                maxBridgeCalls: 25,
                abortSignal: controller.signal,
            }),
        );
    });

    it('propagates AbortSignal to cancel both queued and active bridged executions', async () => {
        // 1. Pre-aborted / queued cancellation
        const queuedController = new AbortController();
        queuedController.abort(new Error('caller cancelled while queued'));
        executeSpy.mockImplementationOnce(async (execParams) => {
            if (execParams.abortSignal?.aborted) {
                return {
                    success: false,
                    error: 'Execution cancelled by caller',
                    errorType: 'CANCELLED',
                };
            }
            return { success: true, output: 1 };
        });

        const action = new TestableExecuteCodeAction();
        const queuedRes = await action.RunInternal(
            makeRunActionParams(
                [{ Name: 'code', Type: 'Input', Value: 'output = 1;' }],
                { AbortSignal: queuedController.signal },
            ),
        );
        expect(queuedRes.Success).toBe(false);
        expect(queuedRes.ResultCode).toBe('CANCELLED');
        expect(executeSpy.mock.calls[0][0].abortSignal).toBe(queuedController.signal);

        // 2. Active bridge call cancelled mid-flight
        const activeController = new AbortController();
        let observedSignalAborted = false;
        const fakeHandlers: BridgeHandlerMap = {
            'rv.RunView': vi.fn(async () => {
                return new Promise((_resolve, reject) => {
                    activeController.signal.addEventListener('abort', () => {
                        observedSignalAborted = true;
                        reject(new Error('aborted during active bridge call'));
                    });
                });
            }),
        };
        const stubBuilder = new StubBridgeBuilder(fakeHandlers);
        vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockReturnValue(stubBuilder);

        executeSpy.mockImplementationOnce(async (execParams) => {
            const bridgePromise = execParams.bridgeHandlers?.['rv.RunView']?.({});
            activeController.abort();
            try {
                await bridgePromise;
                return { success: true, output: 'unexpected' };
            } catch (err) {
                return {
                    success: false,
                    error: err instanceof Error ? err.message : String(err),
                    errorType: execParams.abortSignal?.aborted ? 'CANCELLED' : 'RUNTIME_ERROR',
                };
            }
        });

        const contextUser = new UserInfo(undefined, { ID: 'user-123', Email: 'analyst@example.com' });
        const activeRes = await action.RunInternal(
            makeRunActionParams(
                [
                    { Name: 'code', Type: 'Input', Value: 'output = await utilities.rv.RunView({});' },
                    { Name: 'enableBridge', Type: 'Input', Value: true },
                ],
                { ContextUser: contextUser, AbortSignal: activeController.signal },
            ),
        );
        expect(observedSignalAborted).toBe(true);
        expect(activeRes.Success).toBe(false);
        expect(activeRes.ResultCode).toBe('CANCELLED');
    });
});
