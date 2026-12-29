import { describe, expect, it } from 'vitest';
import {
    BlockRegistry,
    BuildMicrositeNavigation,
    CORE_BLOCK_TYPES,
    CreateDefaultBlockRegistry,
    FlattenMicrositeNavigation,
    GetDefaultBlockRegistry,
    RenderPageBody,
    SanitizePageSpec,
    ValidatePageSpec,
    type IBlockDefinition,
    type IBlockPlugin,
} from '../index.js';
import { BuildAllBlocksSpec } from './fixtures.js';

const EXPECTED_CORE = ['hero', 'split-feature', 'stats', 'rich-text', 'faq', 'cta', 'nav', 'footer', 'form-embed', 'checkout-embed', 'widget-embed', 'custom-island', 'artifact-embed'];

describe('BlockRegistry — core blocks', () => {
    it('ships all 13 core blocks in palette order', () => {
        expect(CORE_BLOCK_TYPES).toEqual(EXPECTED_CORE);
        expect(CreateDefaultBlockRegistry().Types).toEqual(EXPECTED_CORE);
        expect(BlockRegistry.Default.Types).toEqual(expect.arrayContaining(EXPECTED_CORE));
    });

    it('BlockRegistry.Default is one shared instance', () => {
        expect(BlockRegistry.Default).toBe(GetDefaultBlockRegistry());
    });

    it.each([
        ['HeroBanner', 'hero'], ['hero banner', 'hero'], ['FormEmbed', 'form-embed'], ['form_embed', 'form-embed'],
        ['CheckoutEmbed', 'checkout-embed'], ['WidgetEmbed', 'widget-embed'], ['CustomIsland', 'custom-island'],
        ['RichText', 'rich-text'], ['SplitFeature', 'split-feature'], ['CallToAction', 'cta'], ['NavBar', 'nav'],
        ['SiteFooter', 'footer'], ['FAQList', 'faq'], ['StatsBar', 'stats'],
    ])('resolves alias %s → %s', (alias, canonical) => {
        expect(BlockRegistry.Default.ResolveType(alias)).toBe(canonical);
    });

    it('returns null for unknown types', () => {
        expect(BlockRegistry.Default.ResolveType('marquee')).toBeNull();
        expect(BlockRegistry.Default.Get(null)).toBeNull();
    });

    it('renders every core block type with deterministic markup', () => {
        const spec = SanitizePageSpec(BuildAllBlocksSpec());
        const first = RenderPageBody(spec.Blocks);
        const second = RenderPageBody(spec.Blocks);
        expect(first.Html).toBe(second.Html);
        for (const type of EXPECTED_CORE) {
            expect(first.Html).toContain(`data-block-type="${type}"`);
        }
        expect(first.Islands.sort()).toEqual(['checkout', 'custom', 'form', 'widget']);
    });

    it('creates default props from schema defaults', () => {
        const props = BlockRegistry.Default.CreateDefaultProps('cta');
        expect(props).toMatchObject({ Headline: 'Ready to get started?', ButtonLabel: 'Get started', ButtonHref: '#' });
    });

    it('flags missing required props and unknown props', () => {
        const diagnostics = BlockRegistry.Default.ValidateProps('cta', { Headline: 'x', Bogus: 1, onclick: 'x' }, 'Blocks[0]');
        expect(diagnostics.map((d) => d.Code)).toEqual(expect.arrayContaining(['PROP_REQUIRED', 'PROP_UNKNOWN']));
        expect(diagnostics.find((d) => d.Path.endsWith('onclick'))?.Severity).toBe('error');
    });
});

describe('BlockRegistry — extensibility', () => {
    const pricing: IBlockDefinition = {
        Type: 'pricing-table',
        DisplayName: 'Pricing Table',
        Category: 'conversion',
        Aliases: ['PricingTable'],
        Props: { Plans: { Kind: 'string-list', Required: true } },
        Render: (ctx) => `<section data-block-type="pricing-table">${(ctx.Props['Plans'] as string[]).map((p) => `<p>${p}</p>`).join('')}</section>`,
    };

    it('registers custom blocks and plugins on an isolated registry', () => {
        const registry = CreateDefaultBlockRegistry();
        const plugin: IBlockPlugin = { Name: 'Events App', Blocks: [pricing], Aliases: { Tickets: 'checkout-embed' } };
        registry.RegisterPlugin(plugin);
        expect(registry.ResolveType('PricingTable')).toBe('pricing-table');
        expect(registry.ResolveType('Tickets')).toBe('checkout-embed');
        expect(CreateDefaultBlockRegistry().Has('pricing-table')).toBe(false);
        const result = ValidatePageSpec({ SchemaVersion: 1, Blocks: [{ ID: 'p', Type: 'PricingTable', Props: { Plans: ['Gold'] } }] }, { Registry: registry });
        expect(result.Valid).toBe(true);
        const html = RenderPageBody(SanitizePageSpec(result.Spec!, { Registry: registry }).Blocks, { Registry: registry }).Html;
        expect(html).toContain('<p>Gold</p>');
    });

    it('rejects duplicate registration unless Override is set', () => {
        const registry = CreateDefaultBlockRegistry();
        expect(() => registry.Register({ ...pricing, Type: 'hero' })).toThrow(/already registered.*AllowOverride/);
        expect(() => registry.Register({ ...pricing, Type: 'hero' }, { Override: true })).not.toThrow();
    });

    it('L1: rejects a canonical type that collides with an existing alias of another block', () => {
        const registry = CreateDefaultBlockRegistry();
        expect(() => registry.Register({ ...pricing, Type: 'form', Aliases: [] })).toThrow(/collides with existing block 'form-embed'/);
        expect(registry.Has('pricing-table')).toBe(false);
        expect(registry.ResolveType('Form')).toBe('form-embed');
    });

    it('L1: rejects aliases that collide (case/separator-insensitively) and leaves the registry untouched', () => {
        const registry = CreateDefaultBlockRegistry();
        expect(() => registry.Register({ ...pricing, Aliases: ['PricingTable', 'hero_banner'] })).toThrow(/alias 'hero_banner'.*collides with existing block 'hero'/);
        expect(registry.Has('pricing-table')).toBe(false);
        expect(registry.ResolveType('HeroBanner')).toBe('hero');
        expect(() => registry.RegisterAlias('Split Feature', 'hero')).toThrow(/shadow the canonical block type 'split-feature'/);
        expect(() => registry.RegisterAlias('Payment', 'hero')).toThrow(/collides with existing block 'checkout-embed'/);
        expect(() => registry.RegisterPlugin({ Name: 'Clash', Blocks: [], Aliases: { NavBar: 'hero' } })).toThrow(/collides with existing block 'nav'/);
        expect(registry.ResolveType('NavBar')).toBe('nav');
        expect(registry.ResolveType('CTA')).toBe('cta');
    });

    it('L1: allows idempotent aliases for the same block and explicit re-pointing with AllowOverride', () => {
        const registry = CreateDefaultBlockRegistry();
        expect(() => registry.RegisterAlias('hero-banner', 'hero')).not.toThrow();
        registry.Register({ ...pricing, Type: 'form', Aliases: ['Payment'] }, { AllowOverride: true });
        expect(registry.ResolveType('Form')).toBe('form');
        expect(registry.ResolveType('Payment')).toBe('form');
        registry.RegisterAlias('Hero Banner', 'cta', { AllowOverride: true });
        expect(registry.ResolveType('HeroBanner')).toBe('cta');
        registry.RegisterPlugin({ Name: 'Repoint', Blocks: [], Aliases: { Widget: 'hero' } }, { AllowOverride: true });
        expect(registry.ResolveType('widget')).toBe('hero');
    });

    it('L1: keeps the legacy Override flag working as AllowOverride', () => {
        const registry = CreateDefaultBlockRegistry();
        expect(() => registry.Register({ ...pricing, Type: 'hero' }, { AllowOverride: true })).not.toThrow();
        expect(() => registry.Register({ ...pricing, Type: 'cta', Aliases: ['Pricing'] }, { Override: true })).not.toThrow();
        expect(registry.ResolveType('Pricing')).toBe('cta');
    });

    it('L1: never lets an alias shadow another canonical type, even with AllowOverride', () => {
        const registry = CreateDefaultBlockRegistry();
        expect(() => registry.Register({ ...pricing, Type: 'cta', Aliases: ['Hero'] }, { AllowOverride: true })).toThrow(/shadow the canonical block type 'hero'/);
        expect(() => registry.RegisterAlias('rich_text', 'faq', { AllowOverride: true })).toThrow(/shadow/);
        expect(registry.ResolveType('hero')).toBe('hero');
        expect(registry.ResolveType('rich-text')).toBe('rich-text');
    });

    it('rejects non-kebab block types and aliases to unknown types', () => {
        const registry = CreateDefaultBlockRegistry();
        expect(() => registry.Register({ ...pricing, Type: 'Bad Type' })).toThrow(/kebab-case/);
        expect(() => registry.RegisterAlias('Foo', 'nope')).toThrow(/unknown block type/);
    });

    it('clones registries independently', () => {
        const base = CreateDefaultBlockRegistry();
        const copy = base.Clone().Register(pricing);
        expect(copy.Has('pricing-table')).toBe(true);
        expect(base.Has('pricing-table')).toBe(false);
    });
});

describe('BuildMicrositeNavigation', () => {
    const pages = [
        { ID: 'A1', Slug: 'summit', Label: 'Summit', SortOrder: 1 },
        { ID: 'B2', Slug: 'agenda', Label: 'Agenda', ParentPageID: 'a1', SortOrder: 2 },
        { ID: 'C3', Slug: 'speakers', Label: 'Speakers', ParentPageID: 'A1', SortOrder: 1 },
        { ID: 'D4', Slug: 'day-1', Label: 'Day 1', ParentPageID: 'B2' },
        { ID: 'E5', Slug: 'Bad Slug', Label: 'Bad' },
        { ID: 'F6', Slug: 'draft', Label: 'Draft', ParentPageID: 'A1', IsPublished: false },
    ];

    it('builds a sorted tree with case-insensitive parent IDs and an active trail', () => {
        const tree = BuildMicrositeNavigation(pages, { BasePath: '/pages', CurrentPageID: 'd4' });
        expect(tree).toHaveLength(1);
        expect(tree[0].Children.map((c) => c.Label)).toEqual(['Speakers', 'Agenda']);
        expect(tree[0].InActiveTrail).toBe(true);
        expect(tree[0].Children[1].Children[0]).toMatchObject({ Href: '/pages/day-1', Active: true });
        expect(FlattenMicrositeNavigation(tree).map((l) => l.Label)).toEqual(['Summit', 'Speakers', 'Agenda', 'Day 1']);
    });

    it('scopes to a microsite root, includes drafts on request, and survives cycles', () => {
        const cyclic = [...pages, { ID: 'X', Slug: 'x', ParentPageID: 'Y' }, { ID: 'Y', Slug: 'y', ParentPageID: 'X' }];
        const tree = BuildMicrositeNavigation(cyclic, { RootPageID: 'b2', IncludeUnpublished: true });
        expect(tree[0].Label).toBe('Agenda');
        expect(tree[0].Children.map((c) => c.Href)).toEqual(['/day-1']);
        expect(() => BuildMicrositeNavigation(cyclic)).not.toThrow();
        expect(BuildMicrositeNavigation(pages, { IncludeUnpublished: true })[0].Children.map((c) => c.Label)).toContain('Draft');
    });
});
