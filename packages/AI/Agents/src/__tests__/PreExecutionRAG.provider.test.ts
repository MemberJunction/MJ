import { afterEach, describe, expect, it, vi } from 'vitest';
import { type IMetadataProvider, type RunViewParams, UserInfo } from '@memberjunction/core';
import type { MJTemplateContentEntity, MJTemplateEntityExtended, MJTemplateParamEntity } from '@memberjunction/core-entities';
import { TemplateEngineServer } from '@memberjunction/templates';
import { AgentPreExecutionRAG } from '../agent-pre-execution-rag.js';

describe('AgentPreExecutionRAG template provider isolation and active priority selection', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('resolves provider-B templates with Params and selects lowest active Priority number', async () => {
        const user = new UserInfo(null, { ID: '22222222-2222-4222-8222-222222222222', IsActive: true });
        const tmplId = '11111111-1111-4111-8111-111111111111';
        const contentA = { ID: 'tc-a', Priority: 1, IsActive: true, TemplateText: 'Query A' } as unknown as MJTemplateContentEntity;
        const inactiveZeroB = { ID: 'tc-b-inactive', Priority: 0, IsActive: false, TemplateText: 'Disabled' } as unknown as MJTemplateContentEntity;
        const activeOneB = { ID: 'tc-b-1', Priority: 1, IsActive: true, TemplateText: 'Active Priority 1' } as unknown as MJTemplateContentEntity;
        const activeTwoB = { ID: 'tc-b-2', Priority: 2, IsActive: true, TemplateText: 'Active Priority 2' } as unknown as MJTemplateContentEntity;
        const paramB = { ID: 'tp-b', TemplateID: tmplId, Name: 'lastUserMessage' } as unknown as MJTemplateParamEntity;

        const tmplA = { ID: tmplId, Content: [contentA], Params: [] } as unknown as MJTemplateEntityExtended;
        const tmplB = { ID: tmplId, Content: [], Params: [] } as unknown as MJTemplateEntityExtended;

        const providerA = { RunView: vi.fn() } as Partial<IMetadataProvider> as IMetadataProvider;
        const providerB = {
            RunView: vi.fn().mockImplementation(async (params: RunViewParams) => {
                if (params.EntityName === 'MJ: Templates') return { Success: true, Results: [tmplB] };
                if (params.EntityName === 'MJ: Template Contents') return { Success: true, Results: [activeTwoB, inactiveZeroB, activeOneB] };
                if (params.EntityName === 'MJ: Template Params') return { Success: true, Results: [paramB] };
                return { Success: true, Results: [] };
            }),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        const base = (TemplateEngineServer.Instance as unknown as {
            base: { Loaded: boolean; ProviderToUse: IMetadataProvider; Templates: MJTemplateEntityExtended[] };
        }).base;
        vi.spyOn(base, 'Loaded', 'get').mockReturnValue(true);
        vi.spyOn(base, 'ProviderToUse', 'get').mockReturnValue(providerA);
        vi.spyOn(base, 'Templates', 'get').mockReturnValue([tmplA]);
        vi.spyOn(TemplateEngineServer.Instance, 'Config').mockResolvedValue();

        const renderSpy = vi.spyOn(TemplateEngineServer.Instance, 'RenderTemplate').mockImplementation(async (t, c, _d, _sv, _sw, opts) => ({
            Success: true,
            Output: `${c.ID}:params=${t.Params.length}:${opts?.Provider === providerA ? 'A' : opts?.Provider === providerB ? 'B' : 'other'}`,
            Message: '',
        }));

        const rag = new AgentPreExecutionRAG();
        const resolveQuery = (rag as unknown as {
            resolveQuery: (
                row: { QueryTemplateID: string },
                scope: { Name: string; Description: string },
                params: { lastUserMessage: string; agent: { Name: string; Description: string }; contextUser: UserInfo; provider?: IMetadataProvider }
            ) => Promise<string>;
        }).resolveQuery.bind(rag);

        const outA = await resolveQuery(
            { QueryTemplateID: tmplId },
            { Name: 'Scope', Description: '' },
            { lastUserMessage: 'hi', agent: { Name: 'Agent', Description: '' }, contextUser: user, provider: providerA }
        );
        const outB = await resolveQuery(
            { QueryTemplateID: tmplId },
            { Name: 'Scope', Description: '' },
            { lastUserMessage: 'hi', agent: { Name: 'Agent', Description: '' }, contextUser: user, provider: providerB }
        );

        expect(outA).toBe('tc-a:params=0:A');
        expect(outB).toBe('tc-b-1:params=1:B');
        expect(renderSpy).toHaveBeenCalledWith(tmplB, activeOneB, expect.anything(), false, false, { ContextUser: user, Provider: providerB });
    });
});
