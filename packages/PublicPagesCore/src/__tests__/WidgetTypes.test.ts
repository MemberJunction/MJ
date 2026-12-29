import { describe, expect, it } from 'vitest';
import {
    BlockRegistry,
    BuildBlockRegistryWithWidgets,
    CreateBlockDefinitionFromWidgetType,
    ParseWidgetAliases,
    ParseWidgetPropsSchema,
    RegisterExternalWidgetTypes,
    RenderPageDocument,
    SanitizePageSpec,
    ValidatePageSpec,
    type PageWidgetTypeDefinition,
} from '../index.js';

const EVENT_WIDGET: PageWidgetTypeDefinition = {
    ID: '11111111-1111-1111-1111-111111111111',
    Code: 'event-registration',
    DisplayName: 'Event Registration',
    Description: 'Embeds an event registration flow.',
    Category: 'conversion',
    Icon: 'fa-solid fa-calendar-check',
    IslandKind: 'form',
    IslandScriptPath: '/islands/events/register.js',
    CustomElementTag: 'mj-event-registration',
    PropsSchemaJSON: JSON.stringify({
        EventID: { Kind: 'string', Label: 'Event ID', Required: true, MaxLength: 64 },
        Headline: { Kind: 'string', Label: 'Headline', MaxLength: 160 },
        ShowAgenda: { Kind: 'boolean', Label: 'Show agenda', Default: true },
        MaxSeats: { Kind: 'number', Label: 'Max seats', Min: 1, Max: 50 },
        Theme: { Kind: 'enum', Label: 'Theme', EnumValues: ['light', 'dark'], Default: 'light' },
        Tags: { Kind: 'string-list', Label: 'Tags', MaxItems: 5 },
        Sessions: {
            Kind: 'object-list',
            Label: 'Sessions',
            Items: {
                Title: { Kind: 'string', Required: true },
                Room: { Kind: 'string' },
            },
        },
        BannerUrl: { Kind: 'image-url', Label: 'Banner image' },
        DetailsUrl: { Kind: 'url', Label: 'Details link' },
        SummaryHtml: { Kind: 'html', Label: 'Summary' },
        Notes: { Kind: 'text', Label: 'Notes' },
        Metadata: { Kind: 'json', Label: 'Metadata' },
    }),
    DefaultPropsJSON: JSON.stringify({
        Headline: 'Reserve your seat',
        MaxSeats: 4,
    }),
    ConfigDriverClass: 'EventRegistrationWidgetConfigComponent',
    ConversionEventType: 'Form Submit',
    Aliases: 'EventReg, event_signup , EventReg',
    PackageName: '@mj-biz-apps/events-pages',
    Status: 'Active',
};

describe('PageWidgetType registry integration', () => {
    it('parses comma-separated aliases with deduplication', () => {
        expect(ParseWidgetAliases('EventReg, event_signup , eventreg , ')).toEqual(['EventReg', 'event_signup']);
        expect(ParseWidgetAliases(null)).toEqual([]);
    });

    it('parses all supported BlockPropKinds and defensively skips unsafe/invalid schema entries', () => {
        const schema = ParseWidgetPropsSchema(
            JSON.stringify({
                ValidText: { Kind: 'string', Label: 'Title', Required: true },
                BadKind: { Kind: 'script-eval' },
                EmptyEnum: { Kind: 'enum', EnumValues: [] },
                onclick: { Kind: 'string' },
                __proto__: { Kind: 'string' },
                '123bad': { Kind: 'string' },
            }),
            JSON.stringify({ ValidText: '<b>Hello</b>', Undeclared: 'ignored' }),
        );
        expect(Object.keys(schema)).toEqual(['ValidText']);
        expect(schema['ValidText'].Default).toBe('Hello');
    });

    it('registers external widgets on a cloned registry without mutating BlockRegistry.Default', () => {
        expect(BlockRegistry.Default.Has('event-registration')).toBe(false);

        const registry = BuildBlockRegistryWithWidgets([EVENT_WIDGET]);
        expect(BlockRegistry.Default.Has('event-registration')).toBe(false);
        expect(registry.Has('event-registration')).toBe(true);
        expect(registry.ResolveType('EventReg')).toBe('event-registration');
        expect(registry.ResolveType('event_signup')).toBe('event-registration');

        const def = registry.Get('event-registration');
        expect(def?.DisplayName).toBe('Event Registration');
        expect(def?.Category).toBe('conversion');
        expect(def?.Icon).toBe('fa-solid fa-calendar-check');
        expect(def?.Island).toBe('form');

        const defaults = registry.CreateDefaultProps('event-registration');
        expect(defaults).toEqual({ Headline: 'Reserve your seat', ShowAgenda: true, MaxSeats: 4, Theme: 'light' });
    });

    it('validates, sanitizes, and renders an accessible <mj-page-island> with allowlisted src and custom element', () => {
        const registry = BuildBlockRegistryWithWidgets([EVENT_WIDGET]);
        const spec = {
            SchemaVersion: 1,
            Blocks: [
                {
                    ID: 'reg-1',
                    Type: 'EventReg',
                    Props: {
                        EventID: 'evt-42',
                        Headline: 'Join Summit 2026',
                        ShowAgenda: true,
                        MaxSeats: 10,
                        Theme: 'dark',
                        Tags: ['vip', 'keynote'],
                        Sessions: [{ Title: 'Opening', Room: 'Hall A' }],
                        BannerUrl: 'https://cdn.example.com/banner.png',
                        DetailsUrl: '/agenda',
                        SummaryHtml: '<p>Welcome</p>',
                        Notes: 'Bring badge',
                        Metadata: { Track: 'exec' },
                    },
                },
            ],
        };

        const validation = ValidatePageSpec(spec, { Registry: registry });
        expect(validation.Valid).toBe(true);
        const sanitized = SanitizePageSpec(validation.Spec!, { Registry: registry });
        expect(sanitized.Blocks[0].Type).toBe('event-registration');

        const doc = RenderPageDocument({
            Spec: validation.Spec!,
            Title: 'Summit',
            Registry: registry,
        });
        expect(doc.Islands).toContain('form');
        expect(doc.Html).toContain('data-block-type="event-registration"');
        expect(doc.Html).toContain('data-island-kind="form"');
        expect(doc.Html).toContain('data-island-id="reg-1"');
        expect(doc.Html).toContain('data-island-block-id="reg-1"');
        expect(doc.Html).toContain('data-island-src="/islands/events/register.js"');
        expect(doc.Html).toContain('data-island-component="mj-event-registration"');
        expect(doc.Html).toContain('data-island-widget-code="event-registration"');
        expect(doc.Html).toContain('data-island-conversion-event="Form Submit"');
        expect(doc.Html).toContain('Loading Event Registration');
    });

    it('drops unallowlisted external IslandScriptPath origins while keeping relative or allowlisted origins', () => {
        const remoteWidget: PageWidgetTypeDefinition = {
            ...EVENT_WIDGET,
            Code: 'remote-widget',
            Aliases: null,
            IslandScriptPath: 'https://evil.example.com/widget.js',
        };
        const registry = BuildBlockRegistryWithWidgets([remoteWidget]);
        const spec = {
            SchemaVersion: 1,
            Blocks: [{ ID: 'rw1', Type: 'remote-widget', Props: { EventID: 'e1' } }],
        };

        const blocked = RenderPageDocument({ Spec: spec, Title: 'Blocked', Registry: registry });
        expect(blocked.Html).not.toContain('data-island-src=');

        const allowed = RenderPageDocument({
            Spec: spec,
            Title: 'Allowed',
            Registry: registry,
            AllowedIslandOrigins: ['https://evil.example.com'],
        });
        expect(allowed.Html).toContain('data-island-src="https://evil.example.com/widget.js"');
    });

    it('skips deprecated, invalid, or colliding widgets defensively', () => {
        const deprecated: PageWidgetTypeDefinition = { ...EVENT_WIDGET, Code: 'old-widget', Status: 'Deprecated', Aliases: null };
        const badCode: PageWidgetTypeDefinition = { ...EVENT_WIDGET, Code: 'Not Kebab Case!', Aliases: null };
        const collidingAlias: PageWidgetTypeDefinition = { ...EVENT_WIDGET, Code: 'safe-widget', Aliases: 'hero, ValidAlias' };

        expect(CreateBlockDefinitionFromWidgetType(deprecated)).toBeNull();
        expect(CreateBlockDefinitionFromWidgetType(badCode)).toBeNull();

        const reg = BlockRegistry.Default.Clone();
        RegisterExternalWidgetTypes(reg, [deprecated, badCode, collidingAlias]);
        expect(reg.Has('old-widget')).toBe(false);
        expect(reg.Has('safe-widget')).toBe(true);
        expect(reg.ResolveType('hero')).toBe('hero');
        expect(reg.ResolveType('ValidAlias')).toBe('safe-widget');
    });
});

describe('PageWidgetType hardening & CSP frame-src interop', () => {
    it('emits frame-src self when a page renders an island and frame-src none for static pages', () => {
        const registry = BuildBlockRegistryWithWidgets([EVENT_WIDGET]);
        const staticDoc = RenderPageDocument({
            Spec: { SchemaVersion: 1, Blocks: [{ ID: 'h1', Type: 'hero', Props: { Headline: 'Static' } }] },
            Title: 'Static',
            Registry: registry,
        });
        expect(staticDoc.ContentSecurityPolicy).toContain("frame-src 'none'");

        const islandDoc = RenderPageDocument({
            Spec: { SchemaVersion: 1, Blocks: [{ ID: 'reg1', Type: 'event-registration', Props: { EventID: 'e1' } }] },
            Title: 'Island',
            Registry: registry,
        });
        expect(islandDoc.ContentSecurityPolicy).toContain("frame-src 'self'");
    });

    it('gives canonical widget codes priority over aliases in any order and drops oversized aliases without losing the widget', () => {
        const first: PageWidgetTypeDefinition = {
            ...EVENT_WIDGET,
            Code: 'calendar-list',
            DisplayName: 'Calendar List',
            Aliases: `event-rsvp, ${'a'.repeat(80)}`,
        };
        const second: PageWidgetTypeDefinition = {
            ...EVENT_WIDGET,
            Code: 'event-rsvp',
            DisplayName: 'Event RSVP',
            Aliases: null,
        };
        const registry = BuildBlockRegistryWithWidgets([first, second]);
        expect(registry.ResolveType('calendar-list')).toBe('calendar-list');
        expect(registry.ResolveType('event-rsvp')).toBe('event-rsvp');
    });

    it('rejects malformed PropsSchemaJSON instead of silently stripping props, and preserves safe HTML formatting on html props', () => {
        const badSchema: PageWidgetTypeDefinition = {
            ...EVENT_WIDGET,
            Code: 'broken-schema',
            Aliases: null,
            PropsSchemaJSON: '{not valid json',
        };
        expect(CreateBlockDefinitionFromWidgetType(badSchema)).toBeNull();

        const registry = BuildBlockRegistryWithWidgets([EVENT_WIDGET]);
        const doc = RenderPageDocument({
            Spec: {
                SchemaVersion: 1,
                Blocks: [
                    {
                        ID: 'reg-html',
                        Type: 'event-registration',
                        Props: { EventID: 'e1', SummaryHtml: '<p><strong>Early bird</strong> ends Friday</p>' },
                    },
                ],
            },
            Title: 'HTML Prop',
            Registry: registry,
        });
        expect(doc.Html).toContain('&lt;p&gt;&lt;strong&gt;Early bird&lt;/strong&gt; ends Friday&lt;/p&gt;');
    });

    it('retains deprecated widgets when IncludeDeprecated is true and marks them Deprecated', () => {
        const retired: PageWidgetTypeDefinition = { ...EVENT_WIDGET, Code: 'legacy-reg', Aliases: null, Status: 'Deprecated' };
        const renderRegistry = BuildBlockRegistryWithWidgets([retired], BlockRegistry.Default, { IncludeDeprecated: true });
        expect(renderRegistry.Get('legacy-reg')?.Deprecated).toBe(true);
    });
});

describe('PageWidgetType CSP frame-src coverage across all island kinds', () => {
    it.each(['checkout', 'form', 'widget', 'custom'] as const)(
        'includes frame-src self for %s islands',
        (islandKind) => {
            const widget: PageWidgetTypeDefinition = {
                ...EVENT_WIDGET,
                Code: `kind-${islandKind}-widget`,
                Aliases: null,
                IslandKind: islandKind,
                IslandScriptPath: `/${islandKind}/page-island.js`,
            };
            const registry = BuildBlockRegistryWithWidgets([widget]);
            const doc = RenderPageDocument({
                Spec: {
                    SchemaVersion: 1,
                    Blocks: [{ ID: `blk-${islandKind}`, Type: widget.Code, Props: { EventID: 'evt-1' } }],
                },
                Title: `Island ${islandKind}`,
                Registry: registry,
            });
            expect(doc.Islands).toContain(islandKind);
            expect(doc.ContentSecurityPolicy).toContain("frame-src 'self'");
        },
    );
});

describe('External widget island Headline placement (no duplicate headings on hydration)', () => {
    it('places Headline and Subheadline inside <mj-page-island> fallback when IslandScriptPath is set (not duplicated outside)', () => {
        const scriptWidget: PageWidgetTypeDefinition = {
            ...EVENT_WIDGET,
            Code: 'scripted-form-widget',
            Aliases: null,
            IslandScriptPath: '/forms/page-island.js',
            PropsSchemaJSON: JSON.stringify({
                Headline: { Kind: 'string', Label: 'Headline' },
                Subheadline: { Kind: 'string', Label: 'Subheadline' },
                FallbackText: { Kind: 'string', Label: 'Fallback' },
            }),
        };
        const registry = BuildBlockRegistryWithWidgets([scriptWidget]);
        const doc = RenderPageDocument({
            Spec: {
                SchemaVersion: 1,
                Blocks: [
                    {
                        ID: 'form-1',
                        Type: 'scripted-form-widget',
                        Props: {
                            Headline: 'Register for Congress 2027',
                            Subheadline: 'Reserve your spot today',
                            FallbackText: 'Loading form…',
                        },
                    },
                ],
            },
            Title: 'Congress 2027',
            Registry: registry,
        });

        // Must NOT render an outer <h2> before <mj-page-island>
        const islandStart = doc.Html.indexOf('<mj-page-island ');
        const islandEnd = doc.Html.indexOf('</mj-page-island>');
        expect(islandStart).toBeGreaterThan(-1);
        expect(islandEnd).toBeGreaterThan(islandStart);

        const beforeIsland = doc.Html.slice(0, islandStart);
        const insideIsland = doc.Html.slice(islandStart, islandEnd);
        expect(beforeIsland).not.toContain('<h2>Register for Congress 2027</h2>');
        expect(insideIsland).toContain('<div class="mjp-island-fallback"><h2>Register for Congress 2027</h2><p>Reserve your spot today</p><p>Loading form…</p></div>');
    });

    it('keeps outer <h2> when IslandScriptPath is absent (no external script replacing fallback)', () => {
        const inlineWidget: PageWidgetTypeDefinition = {
            ...EVENT_WIDGET,
            Code: 'inline-widget',
            Aliases: null,
            IslandScriptPath: null,
            PropsSchemaJSON: JSON.stringify({
                Headline: { Kind: 'string', Label: 'Headline' },
            }),
        };
        const registry = BuildBlockRegistryWithWidgets([inlineWidget]);
        const doc = RenderPageDocument({
            Spec: {
                SchemaVersion: 1,
                Blocks: [{ ID: 'w-inline', Type: 'inline-widget', Props: { Headline: 'Inline Heading' } }],
            },
            Title: 'Inline',
            Registry: registry,
        });
        const islandStart = doc.Html.indexOf('<mj-page-island ');
        expect(doc.Html.slice(0, islandStart)).toContain('<h2>Inline Heading</h2>');
    });
});
