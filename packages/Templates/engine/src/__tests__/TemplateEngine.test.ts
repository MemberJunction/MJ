import type { MJTemplateEntityExtended } from '@memberjunction/core-entities';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ============================================================================
// Mocks
// ============================================================================

vi.mock('@memberjunction/core', () => ({
    LogError: vi.fn(),
    LogStatus: vi.fn(),
    UserInfo: class {},
    BaseEngine: class {
        static getInstance<T>(): T { return new (this as never)() as T; }
        protected ContextUser = { ID: 'test-user', Name: 'Test' };
        protected Loaded = true;
        async Config() {}
        async Load() {}
        protected async AdditionalLoading() {}
        protected HandleSingleViewResult() {}
        protected RunViewProviderToUse = undefined;
    },
    BaseEnginePropertyConfig: class {},
    IMetadataProvider: class {},
    ValidationErrorInfo: class { Message = ''; },
}));

vi.mock('@memberjunction/core-entities', () => ({
    MJTemplateContentEntity: class {
        ID = '';
        TemplateID = '';
        TemplateText = '';
        Type = '';
        Priority = 0;
    },
    MJTemplateEntityExtended: class {
        ID = '';
        Name = '';
        Content: Array<Record<string, unknown>> = [];
        Params: Array<Record<string, unknown>> = [];

        ValidateTemplateInput(_data: unknown, _contentId?: string) {
            return { Success: true, Errors: [] };
        }
        GetParametersForContent(_contentId: string) {
            return this.Params;
        }
        GetHighestPriorityContent(_type?: string) {
            return this.Content.length > 0 ? this.Content[0] : null;
        }
        GetContentByType(type: string) {
            return this.Content.filter((c: Record<string, unknown>) => c.Type === type);
        }
    },
    MJTemplateParamEntity: class {
        ID = '';
        Name = '';
        Type = 'Scalar';
        DefaultValue: string | null = null;
        TemplateID = '';
    },
    MJTemplateCategoryEntity: class {},
    MJTemplateContentTypeEntity: class {},
}));

const { mockGetAllRegistrations } = vi.hoisted(() => ({
    mockGetAllRegistrations: vi.fn().mockReturnValue([]),
}));
vi.mock('@memberjunction/global', async importOriginal => ({
    ...await importOriginal<typeof import('@memberjunction/global')>(),
    MJGlobal: {
        Instance: {
            ClassFactory: {
                GetAllRegistrations: mockGetAllRegistrations,
                CreateInstance: vi.fn(),
            },
        },
    },
    RegisterClass: () => (target: Function) => target,
    UUIDsEqual: (a: string, b: string) => a?.toLowerCase() === b?.toLowerCase(),
    // TemplateEngineServer now composes the base via BaseSingleton instead of extending it.
    BaseSingleton: class BaseSingletonMock<T> {
        protected constructor() {}
        protected static getInstance<U>(this: new () => U): U {
            return new this();
        }
    },
}));

vi.mock('@memberjunction/templates-base-types', () => ({
    TemplateRenderResult: class { Success = false; Output: string | null = null; Message?: string = undefined; },
    TemplateEngineBase: class {
        // TemplateEngineServer now composes this via `TemplateEngineBase.Instance` (cached singleton).
        private static _inst: unknown;
        static get Instance() { return (this._inst ??= new (this as never)()); }
        static getInstance<T>(): T { return (this as unknown as { Instance: T }).Instance; }
        public ContextUser = { ID: 'test-user', Name: 'Test' };
        public Loaded = true;
        async Config() {}
        async Load() {}
        protected async AdditionalLoading() {}
        protected HandleSingleViewResult() {}
        protected RunViewProviderToUse = undefined;

        private _Metadata = {
            Templates: [],
            TemplateContents: [],
            TemplateParams: [],
            TemplateContentTypes: [],
            TemplateCategories: [],
        };

        get Templates() { return this._Metadata.Templates; }
        get TemplateContents() { return this._Metadata.TemplateContents; }
        get TemplateParams() { return this._Metadata.TemplateParams; }
        get TemplateContentTypes() { return this._Metadata.TemplateContentTypes; }
        get TemplateCategories() { return this._Metadata.TemplateCategories; }

        FindTemplate(name: string) {
            return this._Metadata.Templates.find(
                (t: Record<string, unknown>) => (t.Name as string).trim().toLowerCase() === name.trim().toLowerCase()
            );
        }
    },
}));

// ============================================================================
// Import under test
// ============================================================================
import { TemplateEngineServer, TemplateEntityLoader } from '../TemplateEngine';
import { TemplateEmbedExtension } from '../extensions/TemplateEmbed.extension';
import { LogError, LogStatus } from '@memberjunction/core';

interface EmbedParser { nextToken(): { value: string }; parseSignature(a: null, b: boolean): object; advanceAfterBlockEnd(name: string): void }
interface EmbedNodes { CallExtensionAsync: new (ext: object, prop: string, args: object) => object }

/** Stand-in for TemplateEmbedExtension: the same tag and the same parse. */
class EmbedExtensionStandIn {
    public tags = ['template'];
    public parse(parser: EmbedParser, nodes: EmbedNodes) {
        const tok = parser.nextToken();
        const args = parser.parseSignature(null, true);
        parser.advanceAfterBlockEnd(tok.value);
        return new nodes.CallExtensionAsync(this, 'run', args);
    }
}

/** An extension the variable analysis does not know: the embed's parse under another tag. */
class CustomExtensionStandIn extends EmbedExtensionStandIn {
    public tags = ['custom'];
}

describe('TemplateEntityLoader', () => {
    let loader: TemplateEntityLoader;

    beforeEach(() => {
        loader = new TemplateEntityLoader();
    });

    it('should have async flag set to true', () => {
        expect(loader.async).toBe(true);
    });

    it.each(['42', 'CaseSensitive', '042', 'bbd786ac-5798-4d1d-b467-5280ad4ce2c8'])('looks up %s without numeric conversion', id => {
        const content = [
            { IsActive: false, Priority: 0, TemplateText: 'inactive' },
            { IsActive: true, Priority: 2, TemplateText: 'second' },
            { IsActive: true, Priority: 1, TemplateText: 'first' },
        ];
        const template = { ID: id, IsActive: true, Content: content };
        loader.AddTemplate(id, template as MJTemplateEntityExtended);
        const callback = vi.fn();
        const name = id.includes('-') ? id.toUpperCase() : id;
        loader.getSource(name, callback);
        expect(callback).toHaveBeenCalledWith(null, { src: 'first', path: name, noCache: true });
        expect(content[1].Priority).toBe(2);
        template.IsActive = false;
        loader.getSource(name, callback);
        expect(callback).toHaveBeenLastCalledWith(null, null);
        expect(callback).toHaveBeenCalledTimes(2);
    });

    it('settles missing lookups and distinguishes non-UUID keys', () => {
        expect(() => loader.AddTemplate(' ', { IsActive: true } as MJTemplateEntityExtended)).toThrow(/ID/);
        const callback = vi.fn();
        loader.AddTemplate('042', { IsActive: true, Content: [
            { IsActive: true, Priority: 1, TemplateText: 'leading zero' },
        ] } as MJTemplateEntityExtended);
        loader.getSource('42', callback);
        loader.getSource('042', callback);
        expect(callback).toHaveBeenCalledTimes(2);
        expect(callback).toHaveBeenNthCalledWith(1, null, null);
        expect(callback).toHaveBeenNthCalledWith(2, null, { src: 'leading zero', path: '042', noCache: true });
    });
});

describe('TemplateEngineServer', () => {
    let engine: TemplateEngineServer;

    beforeEach(() => {
        vi.clearAllMocks();
        engine = new TemplateEngineServer();
        // Call SetupNunjucks to initialize the nunjucks environment
        engine.SetupNunjucks();
    });

    describe('Instance', () => {
        it('should return an instance', () => {
            const instance = TemplateEngineServer.Instance;
            expect(instance).toBeDefined();
        });
    });

    describe('SetupNunjucks', () => {
        it('should initialize nunjucks environment and loader', () => {
            engine.SetupNunjucks();
            // Verify the engine can render simple templates after setup
            expect(engine).toBeDefined();
        });
    });

    describe('ClearTemplateCache', () => {
        it('should clear the template cache', () => {
            engine.ClearTemplateCache();
            // No error thrown means success; verify it works after clearing
            expect(() => engine.ClearTemplateCache()).not.toThrow();
        });
    });

    describe('RenderTemplateSimple', () => {
        it('should render a simple template with variables', async () => {
            const result = await engine.RenderTemplateSimple(
                'Hello {{ name }}!',
                { name: 'World' }
            );

            expect(result.Success).toBe(true);
            expect(result.Output).toBe('Hello World!');
        });

        it('should render template with no variables', async () => {
            const result = await engine.RenderTemplateSimple(
                'Static content',
                {}
            );

            expect(result.Success).toBe(true);
            expect(result.Output).toBe('Static content');
        });

        it('should handle template syntax errors gracefully', async () => {
            const result = await engine.RenderTemplateSimple(
                '{% invalid syntax %}',
                {}
            );

            expect(result.Success).toBe(false);
            expect(result.Output).toBeNull();
            expect(result.Message).toBeDefined();
        });

        it('should render template with conditionals', async () => {
            const template = '{% if show %}Visible{% else %}Hidden{% endif %}';

            const resultShow = await engine.RenderTemplateSimple(template, { show: true });
            expect(resultShow.Output).toBe('Visible');

            const resultHide = await engine.RenderTemplateSimple(template, { show: false });
            expect(resultHide.Output).toBe('Hidden');
        });

        it('should render template with loops', async () => {
            const template = '{% for item in items %}{{ item }},{% endfor %}';
            const result = await engine.RenderTemplateSimple(template, { items: ['a', 'b', 'c'] });

            expect(result.Success).toBe(true);
            expect(result.Output).toBe('a,b,c,');
        });

        it('should handle nested object access', async () => {
            const template = '{{ user.name }} - {{ user.address.city }}';
            const result = await engine.RenderTemplateSimple(template, {
                user: { name: 'Alice', address: { city: 'NYC' } },
            });

            expect(result.Success).toBe(true);
            expect(result.Output).toBe('Alice - NYC');
        });

        it('should handle undefined variables gracefully', async () => {
            const result = await engine.RenderTemplateSimple(
                'Value: {{ undefinedVar }}',
                {}
            );

            expect(result.Success).toBe(true);
            expect(result.Output).toBe('Value: ');
        });

        it('should auto-escape HTML by default', async () => {
            const result = await engine.RenderTemplateSimple(
                '{{ content }}',
                { content: '<script>alert("xss")</script>' }
            );

            expect(result.Success).toBe(true);
            expect(result.Output).not.toContain('<script>');
            expect(result.Output).toContain('&lt;script&gt;');
        });

        it('should support safe filter to bypass escaping', async () => {
            const result = await engine.RenderTemplateSimple(
                '{{ content | safe }}',
                { content: '<b>Bold</b>' }
            );

            expect(result.Success).toBe(true);
            expect(result.Output).toBe('<b>Bold</b>');
        });

        it('should support built-in filters', async () => {
            const result = await engine.RenderTemplateSimple(
                '{{ name | upper }}',
                { name: 'hello' }
            );

            expect(result.Success).toBe(true);
            expect(result.Output).toBe('HELLO');
        });
    });

    describe('RenderTemplateSimple autoescape control', () => {
        it('should NOT HTML-escape when autoescape is false (email subject-line case)', async () => {
            const result = await engine.RenderTemplateSimple(
                '{{ company }}',
                { company: 'Acme & Co' },
                { autoescape: false }
            );

            expect(result.Success).toBe(true);
            expect(result.Output).toBe('Acme & Co');
        });

        it('should still HTML-escape when autoescape is explicitly true', async () => {
            const result = await engine.RenderTemplateSimple(
                '{{ company }}',
                { company: 'Acme & Co' },
                { autoescape: true }
            );

            expect(result.Success).toBe(true);
            expect(result.Output).toBe('Acme &amp; Co');
        });

        it('should HTML-escape by default when no options are passed (unchanged behavior)', async () => {
            const result = await engine.RenderTemplateSimple(
                '{{ company }}',
                { company: 'Acme & Co' }
            );

            expect(result.Success).toBe(true);
            expect(result.Output).toBe('Acme &amp; Co');
        });

        it('should support custom filters (json/jsoninline/jsonparse) in no-autoescape mode', async () => {
            const jsonInline = await engine.RenderTemplateSimple(
                '{{ data | jsoninline }}',
                { data: { a: 1, b: 2 } },
                { autoescape: false }
            );
            expect(jsonInline.Success).toBe(true);
            expect(jsonInline.Output).toBe('{"a":1,"b":2}');

            const json = await engine.RenderTemplateSimple(
                '{{ data | json }}',
                { data: { key: 'value' } },
                { autoescape: false }
            );
            expect(json.Success).toBe(true);
            expect(json.Output).toContain('"key"');
            expect(json.Output).toContain('"value"');

            const parsed = await engine.RenderTemplateSimple(
                '{% set obj = jsonStr | jsonparse %}{{ obj.name }}',
                { jsonStr: '{"name":"Alice"}' },
                { autoescape: false }
            );
            expect(parsed.Success).toBe(true);
            expect(parsed.Output).toBe('Alice');
        });

        it('should reuse the lazily-created no-autoescape environment across calls', async () => {
            const first = await engine.RenderTemplateSimple('{{ v }}', { v: 'A & B' }, { autoescape: false });
            const second = await engine.RenderTemplateSimple('{{ v }}', { v: 'C & D' }, { autoescape: false });

            expect(first.Output).toBe('A & B');
            expect(second.Output).toBe('C & D');
        });
    });

    describe('Custom Filters', () => {
        it('should provide json filter for object serialization', async () => {
            const result = await engine.RenderTemplateSimple(
                '{{ data | json | safe }}',
                { data: { key: 'value' } }
            );

            expect(result.Success).toBe(true);
            // json filter with indent=2
            expect(result.Output).toContain('"key"');
            expect(result.Output).toContain('"value"');
        });

        it('should provide jsoninline filter for compact output', async () => {
            const result = await engine.RenderTemplateSimple(
                '{{ data | jsoninline | safe }}',
                { data: { a: 1, b: 2 } }
            );

            expect(result.Success).toBe(true);
            expect(result.Output).toContain('{"a":1,"b":2}');
        });

        it('should provide jsonparse filter to parse JSON strings', async () => {
            const template = '{% set obj = jsonStr | jsonparse %}{{ obj.name }}';
            const result = await engine.RenderTemplateSimple(
                template,
                { jsonStr: '{"name":"Alice"}' }
            );

            expect(result.Success).toBe(true);
            expect(result.Output).toBe('Alice');
        });

        it('should handle jsonparse with invalid JSON gracefully', async () => {
            const template = '{{ badJson | jsonparse }}';
            const result = await engine.RenderTemplateSimple(
                template,
                { badJson: 'not-json' }
            );

            expect(result.Success).toBe(true);
            expect(result.Output).toBe('not-json'); // Returns original string
        });

        it('should handle json filter with circular reference', async () => {
            // The json filter catches errors and returns an error message
            const circular: Record<string, unknown> = {};
            circular.self = circular;

            const result = await engine.RenderTemplateSimple(
                '{{ data | json }}',
                { data: circular }
            );

            expect(result.Success).toBe(true);
            expect(result.Output).toContain('[Error serializing to JSON');
        });
    });

    describe('RenderTemplate', () => {
        it('should return failure when templateContent is null', async () => {
            const templateEntity = {
                IsActive: true,
                ID: 't-1',
                Name: 'Test',
                ValidateTemplateInput: vi.fn().mockReturnValue({ Success: true, Errors: [] }),
                GetParametersForContent: vi.fn().mockReturnValue([]),
            };

            const result = await engine.RenderTemplate(templateEntity as never, null as never, {});

            expect(result.Success).toBe(false);
            expect(result.Message).toContain('templateContent variable is required');
        });

        it('should return failure when TemplateText is empty', async () => {
            const templateEntity = {
                IsActive: true,
                ID: 't-1',
                ValidateTemplateInput: vi.fn().mockReturnValue({ Success: true, Errors: [] }),
                GetParametersForContent: vi.fn().mockReturnValue([]),
            };
            const templateContent = { ID: 'tc-1', IsActive: true, TemplateText: '' };

            const result = await engine.RenderTemplate(
                templateEntity as never,
                templateContent as never,
                {}
            );

            expect(result.Success).toBe(false);
            expect(result.Message).toContain('TemplateText variable is required');
        });

        it('should return failure when validation fails', async () => {
            const templateEntity = {
                IsActive: true,
                ID: 't-1',
                ValidateTemplateInput: vi.fn().mockReturnValue({
                    Success: false,
                    Errors: [
                        { Message: 'Missing required field: name' },
                        { Message: 'Invalid type for age' },
                    ],
                }),
                GetParametersForContent: vi.fn().mockReturnValue([]),
            };
            const templateContent = { ID: 'tc-1', IsActive: true, TemplateText: 'Hello {{ name }}' };

            const result = await engine.RenderTemplate(
                templateEntity as never,
                templateContent as never,
                {}
            );

            expect(result.Success).toBe(false);
            expect(result.Message).toContain('Missing required field: name');
            expect(result.Message).toContain('Invalid type for age');
        });

        it('should skip validation when SkipValidation is true but log warnings by default', async () => {
            const templateEntity = {
                IsActive: true,
                ID: 't-1',
                Name: 'TestTemplate',
                ValidateTemplateInput: vi.fn().mockReturnValue({ Success: true, Errors: [] }),
                GetParametersForContent: vi.fn().mockReturnValue([]),
            };
            const templateContent = { ID: 'tc-1', IsActive: true, TemplateText: 'Hello {{ name }}' };

            const result = await engine.RenderTemplate(
                templateEntity as never,
                templateContent as never,
                { name: 'World' },
                true // SkipValidation
            );

            expect(result.Success).toBe(true);
            // With SkipValidation=true and SuppressWarnings defaulting to false,
            // ValidateTemplateInput IS called for non-fatal warning logging
            expect(templateEntity.ValidateTemplateInput).toHaveBeenCalled();
        });

        it('should log non-fatal validation warnings via LogStatus rather than LogError', async () => {
            vi.mocked(LogError).mockClear();
            vi.mocked(LogStatus).mockClear();

            const templateEntity = {
                IsActive: true,
                ID: 't-1',
                Name: 'TestTemplate',
                ValidateTemplateInput: vi.fn().mockReturnValue({
                    Success: false,
                    Errors: [{ Type: 'Failure', Message: 'Parameter userMessage is required' }],
                }),
                GetParametersForContent: vi.fn().mockReturnValue([]),
            };
            const templateContent = { ID: 'tc-1', IsActive: true, TemplateText: 'Hello {{ name }}' };

            const result = await engine.RenderTemplate(
                templateEntity as never,
                templateContent as never,
                { name: 'World' },
                true // SkipValidation
            );

            expect(result.Success).toBe(true);
            expect(LogStatus).toHaveBeenCalledWith(
                'Template validation warnings (non-fatal) for template "TestTemplate": Parameter userMessage is required'
            );
            expect(LogError).not.toHaveBeenCalled();
        });

        it('should suppress warnings when both SkipValidation and SuppressWarnings are true', async () => {
            const templateEntity = {
                IsActive: true,
                ID: 't-1',
                Name: 'TestTemplate',
                ValidateTemplateInput: vi.fn(),
                GetParametersForContent: vi.fn().mockReturnValue([]),
            };
            const templateContent = { ID: 'tc-1', IsActive: true, TemplateText: 'Hello {{ name }}' };

            const result = await engine.RenderTemplate(
                templateEntity as never,
                templateContent as never,
                { name: 'World' },
                true, // SkipValidation
                true  // SuppressWarnings
            );

            expect(result.Success).toBe(true);
            expect(templateEntity.ValidateTemplateInput).not.toHaveBeenCalled();
        });

        it('should render template with provided data', async () => {
            const templateEntity = {
                IsActive: true,
                ID: 't-1',
                ValidateTemplateInput: vi.fn().mockReturnValue({ Success: true, Errors: [] }),
                GetParametersForContent: vi.fn().mockReturnValue([]),
            };
            const templateContent = { ID: 'tc-1', IsActive: true, TemplateText: 'Dear {{ name }}, welcome!' };

            const result = await engine.RenderTemplate(
                templateEntity as never,
                templateContent as never,
                { name: 'Alice' }
            );

            expect(result.Success).toBe(true);
            expect(result.Output).toBe('Dear Alice, welcome!');
        });

        it('should catch rendering errors', async () => {
            const templateEntity = {
                IsActive: true,
                ID: 't-1',
                ValidateTemplateInput: vi.fn().mockReturnValue({ Success: true, Errors: [] }),
                GetParametersForContent: vi.fn().mockReturnValue([]),
            };
            const templateContent = {
                ID: 'tc-err',
                IsActive: true, TemplateText: '{% if %}missing condition{% endif %}',
            };

            const result = await engine.RenderTemplate(
                templateEntity as never,
                templateContent as never,
                {}
            );

            expect(result.Success).toBe(false);
            expect(result.Output).toBeNull();
        });

        it('should use template caching', async () => {
            const templateEntity = {
                IsActive: true,
                ID: 't-1',
                ValidateTemplateInput: vi.fn().mockReturnValue({ Success: true, Errors: [] }),
                GetParametersForContent: vi.fn().mockReturnValue([]),
            };
            const templateContent = { ID: 'cached-tc', IsActive: true, TemplateText: '{{ x }}' };

            // First render
            const result1 = await engine.RenderTemplate(
                templateEntity as never,
                templateContent as never,
                { x: 'first' }
            );
            expect(result1.Output).toBe('first');

            // Second render with same content ID should use cache
            const result2 = await engine.RenderTemplate(
                templateEntity as never,
                templateContent as never,
                { x: 'second' }
            );
            expect(result2.Output).toBe('second');
        });

        it('renders raw when autoescape is false and escapes by default', async () => {
            const templateEntity = {
                IsActive: true,
                ID: 't-1',
                ValidateTemplateInput: vi.fn().mockReturnValue({ Success: true, Errors: [] }),
                GetParametersForContent: vi.fn().mockReturnValue([]),
            } as never;
            const content = { ID: 'tc-amp', IsActive: true, TemplateText: 'Job Title: {{ Title }}' } as never;
            const raw = await engine.RenderTemplate(templateEntity, content, { Title: 'Affineur & Owner' }, true, true, { autoescape: false });
            const escaped = await engine.RenderTemplate(templateEntity, content, { Title: 'Affineur & Owner' }, true, true);
            expect(raw.Output).toBe('Job Title: Affineur & Owner');
            expect(escaped.Output).toBe('Job Title: Affineur &amp; Owner');
        });

        it('registers the template extensions on the raw environment', async () => {
            const templateEntity = {
                IsActive: true,
                ID: 't-1',
                ValidateTemplateInput: vi.fn().mockReturnValue({ Success: true, Errors: [] }),
                GetParametersForContent: vi.fn().mockReturnValue([]),
            };
            mockGetAllRegistrations.mockReturnValue([{ Key: 'template', SubClass: EmbedExtensionStandIn }]);
            const result = await engine.RenderTemplate(templateEntity as never, { ID: 'tc-ext', IsActive: true, TemplateText: '{% template "Child" %}' } as never, {}, true, true, { autoescape: false });
            mockGetAllRegistrations.mockReturnValue([]);
            // the stand-in parses the tag; without the extension the compile fails with "unknown block tag"
            expect(result.Message ?? '').not.toContain('unknown block tag');
        });
    });

    describe('mergeDefaultValues', () => {
        it('should apply default values for missing parameters', async () => {
            const templateEntity = {
                IsActive: true,
                ID: 't-1',
                ValidateTemplateInput: vi.fn().mockReturnValue({ Success: true, Errors: [] }),
                GetParametersForContent: vi.fn().mockReturnValue([
                    { Name: 'greeting', Type: 'Scalar', DefaultValue: 'Hello' },
                    { Name: 'title', Type: 'Scalar', DefaultValue: 'Mr.' },
                ]),
            };
            const templateContent = {
                ID: 'tc-defaults',
                IsActive: true, TemplateText: '{{ greeting }} {{ title }} {{ name }}',
            };

            const result = await engine.RenderTemplate(
                templateEntity as never,
                templateContent as never,
                { name: 'Smith' }
            );

            expect(result.Success).toBe(true);
            expect(result.Output).toBe('Hello Mr. Smith');
        });

        it('should not override provided values with defaults', async () => {
            const templateEntity = {
                IsActive: true,
                ID: 't-1',
                ValidateTemplateInput: vi.fn().mockReturnValue({ Success: true, Errors: [] }),
                GetParametersForContent: vi.fn().mockReturnValue([
                    { Name: 'greeting', Type: 'Scalar', DefaultValue: 'Hello' },
                ]),
            };
            const templateContent = {
                ID: 'tc-no-override',
                IsActive: true, TemplateText: '{{ greeting }}',
            };

            const result = await engine.RenderTemplate(
                templateEntity as never,
                templateContent as never,
                { greeting: 'Hi' }
            );

            expect(result.Success).toBe(true);
            expect(result.Output).toBe('Hi');
        });

        it('should parse JSON default values for complex types', async () => {
            const templateEntity = {
                IsActive: true,
                ID: 't-1',
                ValidateTemplateInput: vi.fn().mockReturnValue({ Success: true, Errors: [] }),
                GetParametersForContent: vi.fn().mockReturnValue([
                    { Name: 'config', Type: 'Object', DefaultValue: '{"color":"red"}' },
                ]),
            };
            const templateContent = {
                ID: 'tc-json-default',
                IsActive: true, TemplateText: '{{ config.color }}',
            };

            const result = await engine.RenderTemplate(
                templateEntity as never,
                templateContent as never,
                {}
            );

            expect(result.Success).toBe(true);
            expect(result.Output).toBe('red');
        });

        it('should handle non-JSON default values for complex types', async () => {
            const templateEntity = {
                IsActive: true,
                ID: 't-1',
                ValidateTemplateInput: vi.fn().mockReturnValue({ Success: true, Errors: [] }),
                GetParametersForContent: vi.fn().mockReturnValue([
                    { Name: 'data', Type: 'Array', DefaultValue: 'not-json' },
                ]),
            };
            const templateContent = {
                ID: 'tc-nonjson',
                IsActive: true, TemplateText: '{{ data }}',
            };

            const result = await engine.RenderTemplate(
                templateEntity as never,
                templateContent as never,
                {}
            );

            expect(result.Success).toBe(true);
            expect(result.Output).toBe('not-json');
        });

        it('should skip defaults when value is null or undefined', async () => {
            const templateEntity = {
                IsActive: true,
                ID: 't-1',
                ValidateTemplateInput: vi.fn().mockReturnValue({ Success: true, Errors: [] }),
                GetParametersForContent: vi.fn().mockReturnValue([
                    { Name: 'nullDefault', Type: 'Scalar', DefaultValue: null },
                    { Name: 'undefDefault', Type: 'Scalar', DefaultValue: undefined },
                ]),
            };
            const templateContent = {
                ID: 'tc-nulls',
                IsActive: true, TemplateText: '[{{ nullDefault }}][{{ undefDefault }}]',
            };

            const result = await engine.RenderTemplate(
                templateEntity as never,
                templateContent as never,
                {}
            );

            expect(result.Success).toBe(true);
            expect(result.Output).toBe('[][]');
        });

        it('should handle content-specific params overriding global params', async () => {
            const contentId = 'tc-precedence';
            const templateEntity = {
                IsActive: true,
                ID: 't-1',
                ValidateTemplateInput: vi.fn().mockReturnValue({ Success: true, Errors: [] }),
                GetParametersForContent: vi.fn().mockReturnValue([
                    { Name: 'val', Type: 'Scalar', DefaultValue: 'global' }, // global param
                    { Name: 'val', Type: 'Scalar', DefaultValue: 'content-specific', TemplateContentID: contentId }, // content-specific
                ]),
            };
            const templateContent = {
                ID: contentId,
                IsActive: true, TemplateText: '{{ val }}',
            };

            const result = await engine.RenderTemplate(
                templateEntity as never,
                templateContent as never,
                {}
            );

            expect(result.Success).toBe(true);
            expect(result.Output).toBe('content-specific');
        });
    });

    describe('getNunjucksTemplate (caching behavior)', () => {
        it('should cache templates by contentId', async () => {
            // Render same template twice with same content ID
            const templateEntity = {
                IsActive: true,
                ID: 't-1',
                ValidateTemplateInput: vi.fn().mockReturnValue({ Success: true, Errors: [] }),
                GetParametersForContent: vi.fn().mockReturnValue([]),
            };
            const tc = { ID: 'cache-id', IsActive: true, TemplateText: '{{ x }}' };

            await engine.RenderTemplate(templateEntity as never, tc as never, { x: 'a' });
            await engine.RenderTemplate(templateEntity as never, tc as never, { x: 'b' });

            // Both should succeed (cache is being used)
            const result = await engine.RenderTemplate(templateEntity as never, tc as never, { x: 'c' });
            expect(result.Success).toBe(true);
            expect(result.Output).toBe('c');
        });

        it('should automatically recompile when TemplateText changes in-place for the same contentId (MJ-CORE-5 AutoRefresh)', async () => {
            const templateEntity = {
                IsActive: true,
                ID: 't-1',
                ValidateTemplateInput: vi.fn().mockReturnValue({ Success: true, Errors: [] }),
                GetParametersForContent: vi.fn().mockReturnValue([]),
            };
            const tc = { ID: 'auto-refresh-id', IsActive: true, TemplateText: 'Before: {{ x }}' };

            const first = await engine.RenderTemplate(templateEntity as never, tc as never, { x: 'val' });
            expect(first.Success).toBe(true);
            expect(first.Output).toBe('Before: val');

            // Simulate AutoRefresh updating TemplateText on the cached entity
            tc.TemplateText = 'After: {{ x }}!';
            const second = await engine.RenderTemplate(templateEntity as never, tc as never, { x: 'val' });
            expect(second.Success).toBe(true);
            expect(second.Output).toBe('After: val!');
        });
    });

    describe('AddTemplate', () => {
        it('should delegate to the template loader', () => {
            const templateEntity = { ID: 'tmpl-1', Name: 'Test' };

            // Should not throw
            expect(() => engine.AddTemplate(templateEntity as never)).not.toThrow();
        });
    });

    describe('GetReferencedVariables', () => {
        const childTemplate = { Name: 'Child', Content: [{ TemplateText: '{{ childVar }}' }] };

        /** Configures the engine with the given extension registrations. */
        async function configureWith(registrations: Array<{ SubClass: new (...args: never[]) => object; Key: string }>): Promise<void> {
            mockGetAllRegistrations.mockReturnValueOnce(registrations);
            engine.SetupNunjucks();
            await engine.Config(false, { ID: 'test-user', Name: 'Test' } as never);
        }

        beforeEach(() => {
            engine.Templates.push(childTemplate as never);
        });

        afterEach(() => {
            engine.Templates.splice(engine.Templates.indexOf(childTemplate as never), 1);
        });

        it('should parse tags of registered extensions and follow embedded templates found by name', async () => {
            await configureWith([{ SubClass: EmbedExtensionStandIn, Key: 'TemplateEmbed' }]);

            const result = engine.GetReferencedVariables('{% template "Child" %}{{ a }}');

            expect(result.Complete).toBe(true);
            expect(result.Names.has('a')).toBe(true);
            expect(result.Names.has('childVar')).toBe(true);
        });

        it('should return the cached result for the same text until ClearTemplateCache', async () => {
            await configureWith([{ SubClass: EmbedExtensionStandIn, Key: 'TemplateEmbed' }]);
            const text = '{% template "Child" %}';

            const first = engine.GetReferencedVariables(text);
            expect(engine.GetReferencedVariables(text)).toBe(first);

            engine.ClearTemplateCache();
            const afterClear = engine.GetReferencedVariables(text);
            expect(afterClear).not.toBe(first);
            expect(afterClear.Names.has('childVar')).toBe(true);
        });

        it('should keep compiled templates across a warm Config(false) and drop them on Config(true)', async () => {
            await configureWith([{ SubClass: EmbedExtensionStandIn, Key: 'TemplateEmbed' }]);
            const compile = vi.spyOn(engine as unknown as { createNunjucksTemplate: () => unknown }, 'createNunjucksTemplate');
            try {
                // Use a block tag so this test exercises compiled Nunjucks template caching rather than the pure-interpolation fast path.
                await engine.RenderTemplateSimple('{% if name %}Hello {{ name }}{% endif %}', { name: 'World' });
                expect(compile).toHaveBeenCalledTimes(1);

                await engine.Config(false, { ID: 'test-user-2', Name: 'Test2' } as never);
                await engine.RenderTemplateSimple('{% if name %}Hello {{ name }}{% endif %}', { name: 'World' });
                expect(compile).toHaveBeenCalledTimes(1);

                await engine.Config(true, { ID: 'test-user-2', Name: 'Test2' } as never);
                await engine.RenderTemplateSimple('{% if name %}Hello {{ name }}{% endif %}', { name: 'World' });
                expect(compile).toHaveBeenCalledTimes(2);
            } finally {
                compile.mockRestore();
            }
        });

        it('should see an edited embedded template after a warm Config(false)', async () => {
            await configureWith([{ SubClass: EmbedExtensionStandIn, Key: 'TemplateEmbed' }]);
            const text = '{% template "Child" %}{{ a }}';
            expect(engine.GetReferencedVariables(text).Names.has('childVar')).toBe(true);

            // AutoRefresh updates the embedded template in place; the parent's text does not change.
            const content = childTemplate.Content[0];
            const original = content.TemplateText;
            content.TemplateText = '{{ editedChildVar }}';
            try {
                await engine.Config(false, { ID: 'test-user', Name: 'Test' } as never);
                const result = engine.GetReferencedVariables(text);
                expect(result.Names.has('editedChildVar')).toBe(true);
                expect(result.Names.has('childVar')).toBe(false);
            } finally {
                content.TemplateText = original;
            }
        });

        it('should return a frozen result', async () => {
            await configureWith([{ SubClass: EmbedExtensionStandIn, Key: 'TemplateEmbed' }]);

            expect(Object.isFrozen(engine.GetReferencedVariables('{{ a }}'))).toBe(true);
        });

        it('should be incomplete for a tag from a registered extension the analysis does not know', async () => {
            await configureWith([{ SubClass: CustomExtensionStandIn, Key: 'Custom' }]);

            const result = engine.GetReferencedVariables('{% custom "x" %}');

            expect(result.Complete).toBe(false);
            expect(result.Reason).toContain('{% custom %}');
        });

        it('should be incomplete when no registered extension handles a custom tag', async () => {
            await configureWith([]);

            const result = engine.GetReferencedVariables('{% template "Child" %}');

            expect(result.Complete).toBe(false);
        });

        it('should give the same answer before and after the first Config()', async () => {
            mockGetAllRegistrations.mockReturnValueOnce([{ SubClass: EmbedExtensionStandIn, Key: 'TemplateEmbed' }]);
            engine.SetupNunjucks();
            const text = '{% template "Child" %}{{ a }}';

            const before = engine.GetReferencedVariables(text);
            await engine.Config(false, { ID: 'test-user', Name: 'Test' } as never);
            const after = engine.GetReferencedVariables(text);

            expect(before.Complete).toBe(true);
            expect(after.Complete).toBe(true);
            expect([...before.Names].sort()).toEqual([...after.Names].sort());
            expect(before.Names.has('childVar')).toBe(true);
        });

        it('should not cache a result for text that does not parse', async () => {
            await configureWith([]);
            const text = '{% template "Child" %}'; // no registered extension handles the tag

            const first = engine.GetReferencedVariables(text);

            expect(first.Complete).toBe(false);
            expect(first.Reason).toContain('could not be parsed');
            expect(engine.GetReferencedVariables(text)).not.toBe(first);
        });

        it('should not cache a result when a template it pulls in does not parse', async () => {
            await configureWith([{ SubClass: EmbedExtensionStandIn, Key: 'TemplateEmbed' }]);
            const broken = { Name: 'Broken', Content: [{ TemplateText: '{% if %}' }] };
            engine.Templates.push(broken as never);
            try {
                const text = '{% template "Broken" %}{{ a }}';

                const first = engine.GetReferencedVariables(text);

                expect(first.Complete).toBe(false);
                expect(engine.GetReferencedVariables(text)).not.toBe(first);
            } finally {
                engine.Templates.splice(engine.Templates.indexOf(broken as never), 1);
            }
        });

        it('should cache an incomplete result that is not a parse failure', async () => {
            await configureWith([{ SubClass: EmbedExtensionStandIn, Key: 'TemplateEmbed' }]);
            const text = '{% template "Missing" %}';

            const first = engine.GetReferencedVariables(text);

            expect(first.Complete).toBe(false);
            expect(first.Reason).toContain('was not found');
            expect(engine.GetReferencedVariables(text)).toBe(first);
        });

        it('should follow a {% template %} tag parsed by the real TemplateEmbedExtension', async () => {
            await configureWith([{ SubClass: TemplateEmbedExtension, Key: 'TemplateEmbed' }]);

            const result = engine.GetReferencedVariables('{% template "Child", type="HTML" %}');

            expect(result.Complete).toBe(true);
            expect(result.Names.has('childVar')).toBe(true);
        });
    });

    describe('Sync extension-free fast path parity', () => {
        it('renders HTML escaping, raw autoescape:false, loops, and custom json filters identically via fast path', async () => {
            const escaped = await engine.RenderTemplateSimple('Hello {{ name }}', { name: 'Acme & <Co>' });
            expect(escaped).toEqual({ Success: true, Output: 'Hello Acme &amp; &lt;Co&gt;', Message: undefined });

            const raw = await engine.RenderTemplateSimple('Hello {{ name }}', { name: 'Acme & Co' }, { autoescape: false });
            expect(raw).toEqual({ Success: true, Output: 'Hello Acme & Co', Message: undefined });

            const loopResult = await engine.RenderTemplateSimple(
                '{% for item in items %}{% if not loop.first %},{% endif %}{{ item }}{% endfor %} | {{ meta | jsoninline }}',
                { items: ['a', 'b', 'c'], meta: { ok: true } },
            );
            expect(loopResult).toEqual({ Success: true, Output: 'a,b,c | {&quot;ok&quot;:true}', Message: undefined });

            const rawLoopResult = await engine.RenderTemplateSimple(
                '{% for item in items %}{% if not loop.first %},{% endif %}{{ item }}{% endfor %} | {{ meta | jsoninline }}',
                { items: ['a', 'b', 'c'], meta: { ok: true } },
                { autoescape: false },
            );
            expect(rawLoopResult).toEqual({ Success: true, Output: 'a,b,c | {"ok":true}', Message: undefined });
        });

        it('returns structured error result when sync fast-path template syntax throws', async () => {
            const bad = await engine.RenderTemplateSimple('{{ unclosed', {});
            expect(bad.Success).toBe(false);
            expect(bad.Output).toBeNull();
            expect(typeof bad.Message).toBe('string');
            expect(bad.Message!.length).toBeGreaterThan(0);
        });

        it('renders via RenderTemplateSimple even before Config/SetupNunjucks initializes _nunjucksEnv', async () => {
            const prevEnv = Reflect.get(engine, '_nunjucksEnv');
            try {
                Reflect.set(engine, '_nunjucksEnv', undefined);
                engine.ClearTemplateCache();
                const res = await engine.RenderTemplateSimple('Hello {{ who }}!', { who: 'World' });
                expect(res).toEqual({ Success: true, Output: 'Hello World!', Message: undefined });
            } finally {
                Reflect.set(engine, '_nunjucksEnv', prevEnv);
                engine.ClearTemplateCache();
            }
        });
    });
});
