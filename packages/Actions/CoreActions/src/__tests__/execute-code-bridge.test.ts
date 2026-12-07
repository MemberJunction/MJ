import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { MJGlobal } from '@memberjunction/global';
import { RunActionParams, RuntimeActionBridgeBuilder } from '@memberjunction/actions-base';
import { UserInfo } from '@memberjunction/core';
import { ExecuteCodeAction } from '../custom/code-execution/execute-code.action';
import { ExecuteCodeServiceProvider } from '../custom/code-execution/execute-code-service-provider';

describe('ExecuteCodeAction governed RuntimeActionBridge wiring', () => {
    const executeMock = vi.fn();

    beforeEach(() => {
        executeMock.mockReset();
        executeMock.mockResolvedValue({
            success: true,
            output: { rowCount: 3 },
            logs: [],
            executionTimeMs: 5,
        });
        vi.spyOn(ExecuteCodeServiceProvider.Instance, 'GetService').mockReturnValue({
            execute: executeMock,
        } as unknown as ReturnType<typeof ExecuteCodeServiceProvider.Instance.GetService>);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('runs pure JS without bridge handlers when enableBridge is omitted/false', async () => {
        const action = new ExecuteCodeAction();
        const params = {
            Action: {} as RunActionParams['Action'],
            Params: [{ Name: 'code', Type: 'Input', Value: 'output = 1 + 1;' }],
        } as unknown as RunActionParams;

        const res = await (action as unknown as { InternalRunAction(p: RunActionParams): Promise<{ Success: boolean; ResultCode: string }> }).InternalRunAction(params);
        expect(res.Success).toBe(true);
        expect(executeMock).toHaveBeenCalledWith(
            expect.objectContaining({
                code: 'output = 1 + 1;',
                language: 'javascript',
            }),
        );
        expect(executeMock.mock.calls[0][0].bridgeHandlers).toBeUndefined();
    });

    it('fails closed with MISSING_CONTEXT_USER when enableBridge=true without ContextUser', async () => {
        const action = new ExecuteCodeAction();
        const params = {
            Action: {} as RunActionParams['Action'],
            Params: [
                { Name: 'code', Type: 'Input', Value: 'output = await utilities.rv.RunView({});' },
                { Name: 'enableBridge', Type: 'Input', Value: true },
            ],
        } as unknown as RunActionParams;

        const res = await (action as unknown as { InternalRunAction(p: RunActionParams): Promise<{ Success: boolean; ResultCode: string }> }).InternalRunAction(params);
        expect(res.Success).toBe(false);
        expect(res.ResultCode).toBe('MISSING_CONTEXT_USER');
        expect(executeMock).not.toHaveBeenCalled();
    });

    it('wires RuntimeActionBridgeBuilder handlers and preamble under ContextUser when enableBridge=true', async () => {
        const fakeHandlers = { 'rv.RunView': vi.fn() };
        const buildHandlersMock = vi.fn().mockReturnValue(fakeHandlers);
        vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockReturnValue({
            BuildHandlers: buildHandlersMock,
            GetPreamble: () => '/* bridge preamble */',
        } as unknown as RuntimeActionBridgeBuilder);

        const contextUser = { ID: 'user-123', Email: 'analyst@example.com' } as UserInfo;
        const action = new ExecuteCodeAction();
        const params = {
            Action: {} as RunActionParams['Action'],
            ContextUser: contextUser,
            Params: [
                { Name: 'code', Type: 'Input', Value: 'output = await utilities.rv.RunView({ EntityName: "Users" });' },
                { Name: 'enableBridge', Type: 'Input', Value: 'true' },
                { Name: 'allowedEntities', Type: 'Input', Value: '["Users","MJ: AI Models"]' },
                { Name: 'maxBridgeCalls', Type: 'Input', Value: 25 },
            ],
        } as unknown as RunActionParams;

        const res = await (action as unknown as { InternalRunAction(p: RunActionParams): Promise<{ Success: boolean; ResultCode: string }> }).InternalRunAction(params);
        expect(res.Success).toBe(true);
        expect(buildHandlersMock).toHaveBeenCalledWith(
            expect.objectContaining({
                contextUser,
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
        expect(executeMock).toHaveBeenCalledWith(
            expect.objectContaining({
                code: '/* bridge preamble */\noutput = await utilities.rv.RunView({ EntityName: "Users" });',
                bridgeHandlers: fakeHandlers,
                maxBridgeCalls: 25,
            }),
        );
    });
});
