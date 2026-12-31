import { describe, it, expect, vi } from 'vitest';
import type { MJActionEntityExtended, RunActionParams } from '@memberjunction/actions-base';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { ActionEngineServer } from '../generic/ActionEngine';
import { WithActionExecution } from '../generic/ActionExecutionContext';

class Probe extends ActionEngineServer {
    public constructor() { super(); }
    public readonly Prepare = vi.fn();
    public readonly Filter = vi.fn();
    protected override async ValidateInputs(): Promise<boolean> { this.Prepare(); return false; }
    protected override async RunFilters(): Promise<boolean> { this.Filter(); return false; }
}

const action = { ID: 'abcdef00-0000-4000-8000-000000000001', Name: 'Trusted', Status: 'Active' } as MJActionEntityExtended;
function fixture() {
    const engine = new Probe();
    const Check = vi.fn().mockResolvedValue({ ActionID: action.ID, Reason: 'private reason' });
    engine.SetExecutionPolicy({ Check });
    vi.spyOn(engine, 'Actions', 'get').mockReturnValue([action]);
    vi.spyOn(engine, 'ActionParams', 'get').mockReturnValue([]);
    const request: RunActionParams = {
        Action: action, ContextUser: { ID: 'caller' } as UserInfo, Provider: {} as IMetadataProvider,
        Filters: [], Params: [{ Name: 'value', Type: 'Input', Value: 'private input' }],
    };
    return { engine, Check, request };
}

describe('authoritative action gate', () => {
    it('reaches ValidateInputs when authorization succeeds (positive control)', async () => {
        const { engine, Check, request } = fixture();
        Check.mockResolvedValueOnce(null);
        const result = await engine.RunAction({ ...request, SkipActionLog: true });
        expect(Check).toHaveBeenCalledOnce();
        expect(engine.Prepare).toHaveBeenCalledOnce();
        expect(result.PreDispatchAborted).toBeUndefined();
    });

    it.each(['refusal', 'unreadable'])('stops before validation, filters and defaults on %s', async mode => {
        const { engine, Check, request } = fixture();
        if (mode === 'unreadable') Check.mockRejectedValue(new Error('private reason'));
        const result = await engine.RunAction(request);
        expect(Check).toHaveBeenCalledOnce();
        expect(result).toMatchObject({ Success: false, PreDispatchAborted: true, ResultCode: 'ACTION_NOT_AUTHORIZED', Params: [] });
        expect(JSON.stringify(result)).not.toContain('private');
        expect(engine.Prepare).not.toHaveBeenCalled();
        expect(engine.Filter).not.toHaveBeenCalled();
    });

    it('cancels a pending decision without admitting the action or reusing that decision', async () => {
        const { engine, Check, request } = fixture();
        const controller = new AbortController();
        request.AbortSignal = controller.signal;
        let start!: () => void;
        let finish!: () => void;
        const started = new Promise<void>(resolve => { start = resolve; });
        const gate = new Promise<null>(resolve => { finish = () => resolve(null); });
        Check.mockImplementationOnce(() => { start(); return gate; });
        const result = engine.RunAction(request);
        await started;
        controller.abort('cancelled');
        expect(await result).toMatchObject({ PreDispatchAborted: true, Message: 'cancelled' });
        finish();
        expect((await engine.RunAction({ ...request, AbortSignal: undefined })).ResultCode).toBe('ACTION_NOT_AUTHORIZED');
        expect(Check).toHaveBeenCalledTimes(2);
        expect(engine.Prepare).not.toHaveBeenCalled();
    });

    it('refuses inactive actions before checking permissions', async () => {
        const { engine, Check, request } = fixture();
        request.Action = { ID: action.ID, Status: 'Disabled' } as MJActionEntityExtended;
        expect((await engine.RunAction(request)).ResultCode).toBe('ACTION_NOT_ACTIVE');
        expect(Check).not.toHaveBeenCalled();
    });

    it('RunNestedAction requires full authorization outside an outer action, inherits the outer grant for the same principal, and refuses cross-user/cross-provider calls', async () => {
        const { engine, Check, request } = fixture();
        const provider = request.Provider!;
        const user = request.ContextUser;
        // 1. Outside an outer action, RunNestedAction enforces the policy just like RunAction.
        const standalone = await engine.RunNestedAction(request);
        expect(standalone.ResultCode).toBe('ACTION_NOT_AUTHORIZED');
        expect(Check).toHaveBeenCalledTimes(1);
        expect(engine.Prepare).not.toHaveBeenCalled();

        // 2. Inside an active outer action for the same principal & provider, RunNestedAction inherits
        //    the outer grant without failing on a separate top-level policy refusal.
        Check.mockClear();
        const nested = await WithActionExecution(
            { User: user, Provider: provider },
            { Check: async () => null },
            () => engine.RunNestedAction({ ...request, SkipActionLog: true }),
            undefined,
            undefined,
            action
        );
        expect(nested.ResultCode).not.toBe('ACTION_NOT_AUTHORIZED');
        expect(Check).not.toHaveBeenCalled();
        expect(engine.Prepare).toHaveBeenCalledOnce();

        // 3. Inside an active outer action, switching user or provider is refused.
        engine.Prepare.mockClear();
        const otherUser = await WithActionExecution(
            { User: user, Provider: provider },
            { Check: async () => null },
            () => engine.RunNestedAction({ ...request, ContextUser: { ID: 'other-user' } as UserInfo }),
            undefined,
            undefined,
            action
        );
        expect(otherUser.ResultCode).toBe('ACTION_NOT_AUTHORIZED');
        expect(engine.Prepare).not.toHaveBeenCalled();

        const otherProvider = await WithActionExecution(
            { User: user, Provider: provider },
            { Check: async () => null },
            () => engine.RunNestedAction({ ...request, Provider: {} as IMetadataProvider }),
            undefined,
            undefined,
            action
        );
        expect(otherProvider.ResultCode).toBe('ACTION_NOT_AUTHORIZED');
        expect(engine.Prepare).not.toHaveBeenCalled();
    });
});
