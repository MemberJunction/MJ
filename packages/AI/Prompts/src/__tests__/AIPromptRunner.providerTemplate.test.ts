import { afterEach, describe, expect, it, vi } from 'vitest';
import { type IMetadataProvider, type RunViewParams, UserInfo } from '@memberjunction/core';
import type { MJTemplateContentEntity, MJTemplateEntityExtended, MJTemplateParamEntity } from '@memberjunction/core-entities';
import { TemplateEngineServer } from '@memberjunction/templates';
import { AIPromptRunner } from '../AIPromptRunner.js';

describe('AIPromptRunner template resolution (default providerless and explicit multi-provider)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('resolves cached templates for a default-constructed AIPromptRunner with omitted params.provider', async () => {
        const user = new UserInfo(null, { ID: '22222222-2222-4222-8222-222222222222', IsActive: true });
        const tmplAId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
        const tmplA = { ID: tmplAId, Name: 'Cached A Template', IsActive: true, Content: [], Params: [] } as unknown as MJTemplateEntityExtended;
        const providerA = { RunView: vi.fn() } as Partial<IMetadataProvider> as IMetadataProvider;

        const base = (TemplateEngineServer.Instance as unknown as {
            base: { Loaded: boolean; ProviderToUse: IMetadataProvider; Templates: MJTemplateEntityExtended[] };
        }).base;
        vi.spyOn(base, 'Loaded', 'get').mockReturnValue(true);
        vi.spyOn(base, 'ProviderToUse', 'get').mockReturnValue(providerA);
        vi.spyOn(base, 'Templates', 'get').mockReturnValue([tmplA]);

        const runner = new AIPromptRunner();
        const loadTemplate = (runner as unknown as {
            loadTemplate: (id: string, u?: UserInfo, p?: IMetadataProvider) => Promise<MJTemplateEntityExtended | null>;
        }).loadTemplate.bind(runner);

        const loaded = await loadTemplate(tmplAId, user);
        expect(loaded).toBe(tmplA);
        expect(providerA.RunView).not.toHaveBeenCalled();
    });

    it('resolves a provider-B prompt template through params.provider when TemplateEngineServer is initialized on provider A', async () => {
        const user = new UserInfo(null, { ID: '22222222-2222-4222-8222-222222222222', IsActive: true });
        const tmplBId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
        const contentB = { ID: 'cb-1', TemplateID: tmplBId, Priority: 1, IsActive: true, TemplateText: 'Prompt B' } as unknown as MJTemplateContentEntity;
        const paramB = { ID: 'pb-1', TemplateID: tmplBId, Name: 'topic' } as unknown as MJTemplateParamEntity;
        const tmplB = { ID: tmplBId, Name: 'B Prompt Template', IsActive: true, Content: [], Params: [] } as unknown as MJTemplateEntityExtended;

        const providerA = { RunView: vi.fn() } as Partial<IMetadataProvider> as IMetadataProvider;
        const providerB = {
            RunView: vi.fn().mockImplementation(async (params: RunViewParams) => {
                if (params.EntityName === 'MJ: Templates') return { Success: true, Results: [tmplB] };
                if (params.EntityName === 'MJ: Template Contents') return { Success: true, Results: [contentB] };
                if (params.EntityName === 'MJ: Template Params') return { Success: true, Results: [paramB] };
                return { Success: true, Results: [] };
            }),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        const base = (TemplateEngineServer.Instance as unknown as {
            base: { Loaded: boolean; ProviderToUse: IMetadataProvider; Templates: MJTemplateEntityExtended[] };
        }).base;
        vi.spyOn(base, 'Loaded', 'get').mockReturnValue(true);
        vi.spyOn(base, 'ProviderToUse', 'get').mockReturnValue(providerA);
        vi.spyOn(base, 'Templates', 'get').mockReturnValue([]);

        const runner = new AIPromptRunner();
        const loadTemplate = (runner as unknown as {
            loadTemplate: (id: string, u?: UserInfo, p?: IMetadataProvider) => Promise<MJTemplateEntityExtended | null>;
        }).loadTemplate.bind(runner);

        const loaded = await loadTemplate(tmplBId, user, providerB);
        expect(loaded).toBe(tmplB);
        expect(loaded?.Content).toEqual([contentB]);
        expect(loaded?.Params).toEqual([paramB]);
    });
});
