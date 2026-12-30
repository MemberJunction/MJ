import { afterEach, describe, expect, it, vi } from 'vitest';
import { type IMetadataProvider, type RunViewParams, UserInfo } from '@memberjunction/core';
import type { MJTemplateContentEntity, MJTemplateEntityExtended, MJTemplateParamEntity } from '@memberjunction/core-entities';
import { TemplateEngineServer } from '../TemplateEngine.js';
import { TemplateExtensionBase, type Parser, type Nodes } from '../extensions/TemplateExtensionBase.js';

interface PlainConsumerData {
    Name: string;
    Count: number;
}

class LegacyPropertyTagExtension extends TemplateExtensionBase {
    tags = ['legacy_tag'];
    public parse(parser: Parser, nodes: Nodes): object {
        const tok = parser.nextToken();
        const args = parser.parseSignature(null, true);
        parser.advanceAfterBlockEnd(tok.value);
        return new nodes.CallExtensionAsync(this, 'run', args);
    }
    public run(): void {
        // no-op
    }
}

describe('5.x TypeScript source compatibility and multi-provider template resolution', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('accepts interface-typed data without a string index signature in RenderTemplateSimple', async () => {
        const data: PlainConsumerData = { Name: 'Alice', Count: 3 };
        const res = await TemplateEngineServer.Instance.RenderTemplateSimple('Hello {{ Name }} ({{ Count }})', data);
        expect(res.Success).toBe(true);
        expect(res.Output).toBe('Hello Alice (3)');
    });

    it('preserves subclass property declarations on TemplateExtensionBase.tags', () => {
        const ext = new LegacyPropertyTagExtension(new UserInfo(null, { ID: 'u-1', IsActive: true }));
        expect(ext.tags).toEqual(['legacy_tag']);
        expect(ext.Tags).toEqual(['legacy_tag']);
    });

    it('resolves provider-B templates with Content and Params via ResolveTemplate even when singleton is loaded on provider A', async () => {
        const engine = TemplateEngineServer.Instance;
        const user = new UserInfo(null, { ID: '22222222-2222-4222-8222-222222222222', IsActive: true });
        const tmplA = { ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', Name: 'Shared', IsActive: true, Content: [], Params: [] } as unknown as MJTemplateEntityExtended;
        const contentB = { ID: 'cb-1', TemplateID: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', Type: 'Text', Priority: 1, IsActive: true, TemplateText: 'From B' } as unknown as MJTemplateContentEntity;
        const paramB = { ID: 'pb-1', TemplateID: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', Name: 'x' } as unknown as MJTemplateParamEntity;
        const tmplB = { ID: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', Name: 'OnlyInB', IsActive: true, Content: [], Params: [] } as unknown as MJTemplateEntityExtended;

        const providerA = { RunView: vi.fn() } as Partial<IMetadataProvider> as IMetadataProvider;
        const providerB = {
            RunView: vi.fn().mockImplementation(async (params: RunViewParams) => {
                if (params.EntityName === 'MJ: Templates') return { Success: true, Results: [tmplB] };
                if (params.EntityName === 'MJ: Template Contents') return { Success: true, Results: [contentB] };
                if (params.EntityName === 'MJ: Template Params') return { Success: true, Results: [paramB] };
                return { Success: true, Results: [] };
            }),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        const base = (engine as unknown as { base: { Loaded: boolean; ProviderToUse: IMetadataProvider; Templates: MJTemplateEntityExtended[] } }).base;
        vi.spyOn(base, 'Loaded', 'get').mockReturnValue(true);
        vi.spyOn(base, 'ProviderToUse', 'get').mockReturnValue(providerA);
        vi.spyOn(base, 'Templates', 'get').mockReturnValue([tmplA]);

        const resolvedA = await engine.ResolveTemplate({ ID: tmplA.ID }, user, providerA);
        const resolvedB = await engine.ResolveTemplate({ ID: tmplB.ID }, user, providerB);

        expect(resolvedA).toBe(tmplA);
        expect(providerA.RunView).not.toHaveBeenCalled();
        expect(resolvedB).toBe(tmplB);
        expect(resolvedB?.Content).toEqual([contentB]);
        expect(resolvedB?.Params).toEqual([paramB]);
    });

    it('throws when template parameter loading fails on a distinct provider instead of returning an incomplete template', async () => {
        const engine = TemplateEngineServer.Instance;
        const user = new UserInfo(null, { ID: '22222222-2222-4222-8222-222222222222', IsActive: true });
        const tmplB = { ID: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', Name: 'OnlyInB', IsActive: true, Content: [], Params: [] } as unknown as MJTemplateEntityExtended;
        const providerA = { RunView: vi.fn() } as Partial<IMetadataProvider> as IMetadataProvider;
        const providerB = {
            RunView: vi.fn().mockImplementation(async (params: RunViewParams) => {
                if (params.EntityName === 'MJ: Templates') return { Success: true, Results: [tmplB] };
                if (params.EntityName === 'MJ: Template Contents') return { Success: true, Results: [] };
                if (params.EntityName === 'MJ: Template Params') return { Success: false, Results: [], ErrorMessage: 'permission denied' };
                return { Success: true, Results: [] };
            }),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        const base = (engine as unknown as { base: { Loaded: boolean; ProviderToUse: IMetadataProvider; Templates: MJTemplateEntityExtended[] } }).base;
        vi.spyOn(base, 'Loaded', 'get').mockReturnValue(true);
        vi.spyOn(base, 'ProviderToUse', 'get').mockReturnValue(providerA);
        vi.spyOn(base, 'Templates', 'get').mockReturnValue([]);

        await expect(engine.ResolveTemplate({ ID: tmplB.ID }, user, providerB))
            .rejects.toThrow(/Failed to load template parameters/);
    });
});
