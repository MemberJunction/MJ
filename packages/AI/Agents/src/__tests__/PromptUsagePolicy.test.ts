import { afterEach, describe, expect, it, vi } from 'vitest';
import { UserInfo, type IMetadataProvider } from '@memberjunction/core';
import { GetPromptUsagePolicy, SetPromptUsagePolicy, type PromptUsageRequest } from '../PromptUsagePolicy';

const request: PromptUsageRequest = {
    Kind: 'RoutinePrompt',
    User: new UserInfo(undefined, { ID: '71f481ba-9736-47b3-ae89-f1b7517b902d' }),
    Provider: {} as IMetadataProvider,
    RoutineID: '9569b493-c3f1-4b5d-a2d4-845a1ea76668',
};

describe('Prompt usage policy', () => {
    afterEach(() => SetPromptUsagePolicy(undefined));

    it('fails closed before host configuration', async () => {
        await expect(GetPromptUsagePolicy().Reserve(request)).rejects.toThrow('unavailable');
    });

    it('checks the principal and forwards the original request to the installed host', async () => {
        const reservation = { Complete: vi.fn(), Release: vi.fn() };
        const policy = GetPromptUsagePolicy();
        const reserve = vi.fn(async () => reservation);
        SetPromptUsagePolicy({ Reserve: reserve });
        await expect(policy.Reserve({ ...request, User: new UserInfo(undefined, { ID: ' ' }) })).rejects.toThrow();
        expect(reserve).not.toHaveBeenCalled();
        expect(await policy.Reserve(request)).toBe(reservation);
        expect(reserve).toHaveBeenCalledWith(request);
    });
});
