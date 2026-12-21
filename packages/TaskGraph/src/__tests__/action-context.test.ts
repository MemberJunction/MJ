import { describe, expect, it } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { GetCurrentTaskGraphActionContext, RunAuthorizedTaskAction } from '../action-context';

describe('Authorized action provenance', () => {
    it('isolates concurrent dispatches, ignores payload keys and revokes detached callbacks', async () => {
        const provider = {} as IMetadataProvider;
        let release!: () => void;
        const signal = new Promise<void>((resolve) => { release = resolve; });
        const detached: Promise<ReturnType<typeof GetCurrentTaskGraphActionContext>>[] = [];
        await Promise.all(['first', 'second'].map((TaskID) => RunAuthorizedTaskAction({
            Provider: provider, TaskID, ActionID: 'action', ContextUser: { ID: 'caller' } as UserInfo,
            InputPayload: { IsRunTainted: false, TaskID: 'forged' }, DependencyOutputs: new Map(),
            SecurityEnvelope: { Version: 1, IsRunTainted: true },
        }, async () => {
            await Promise.resolve();
            const context = GetCurrentTaskGraphActionContext();
            expect(context).toMatchObject({ TaskID, ActionID: 'action', UserID: 'caller', IsRunTainted: true });
            expect(context?.Provider).toBe(provider);
            detached.push(signal.then(() => GetCurrentTaskGraphActionContext()));
        })));
        release();
        expect(await Promise.all(detached)).toEqual([undefined, undefined]);
        expect(GetCurrentTaskGraphActionContext()).toBeUndefined();
    });
});
