import { IMetadataProvider, LogError, LogStatus, UserInfo, ValidationErrorInfo } from "@memberjunction/core";
import { MJTemplateCategoryEntity, MJTemplateContentEntity, MJTemplateContentTypeEntity, MJTemplateEntityExtended, MJTemplateParamEntity } from "@memberjunction/core-entities";
import nunjucks from 'nunjucks';
import { BaseSingleton, MJGlobal, UUIDsEqual, IsValidUUID, NormalizeUUID } from "@memberjunction/global";
import { TemplateExtensionBase } from "./extensions/TemplateExtensionBase.js";
import { HardenNunjucksRuntime } from "./NunjucksSandbox.js";
import { type ActiveRenderScope, RejectRender, WithRenderFailureHandler, CurrentTemplateRenderUser, CurrentRenderScope, RunInRenderScope, RunAsTemplateRenderUser } from "./TemplateRenderUser.js";
import { SelectActiveContent, TemplateRenderBudget } from "./TemplateRenderPolicy.js";
import { TemplateRenderOptions, TemplateRenderResult, TemplateEngineBase } from '@memberjunction/templates-base-types'

// Stored templates are user-editable, so nunjucks is guarded as soon as the engine loads. The guard
// is process-wide: it also covers nunjucks environments that other packages create.
HardenNunjucksRuntime();

type TemplateData = Record<string, unknown>;

interface SimpleCachedTemplateEntry {
    template: nunjucks.Template;
    sourceText: string;
}

interface StoredCachedTemplateEntry extends SimpleCachedTemplateEntry {}

/**
 * This class extends the nunjucks loader to allow adding templates directly to the loader
 */
export class TemplateEntityLoader extends nunjucks.Loader {
    public readonly Async = true;
    /** @deprecated Use {@link Async}. */
    public get async(): true { return this.Async; }

    private readonly identifiers = new Map<string, MJTemplateEntityExtended>();
    private readonly names = new Map<string, MJTemplateEntityExtended>();

    public AddTemplate(templateId: string, template: MJTemplateEntityExtended): void {
        if (!templateId?.trim()) throw new Error('Missing template ID');
        if (IsValidUUID(templateId)) this.identifiers.set(NormalizeUUID(templateId), template);
        else this.names.set(templateId, template);
    }

    public GetSource(name: string, callback: nunjucks.Callback<Error, nunjucks.LoaderSource>): void {
        let source: nunjucks.LoaderSource | null = null;
        try {
            const template = IsValidUUID(name) ? this.identifiers.get(NormalizeUUID(name)) : this.names.get(name);
            const content = template && SelectActiveContent(template);
            if (content) source = { src: content.TemplateText, path: name, noCache: true };
        } catch (error) {
            callback(error instanceof Error ? error : new Error(String(error)), null);
            return;
        }
        callback(null, source);
    }

    /** @deprecated Use {@link GetSource}. */
    public getSource(name: string, callback: nunjucks.Callback<Error, nunjucks.LoaderSource>): void {
        this.GetSource(name, callback);
    }
}

/**
 * TemplateEngine is used for accessing template metadata/caching it, and rendering templates
 */
export class TemplateEngineServer extends BaseSingleton<TemplateEngineServer> {
    public static get Instance(): TemplateEngineServer {
        return super.getInstance<TemplateEngineServer>();
    }

    /**
     * Composition over inheritance (mirrors AIEngine/AIEngineBase): this is the server-side template
     * RENDERER (nunjucks environment + compiled-template cache) wrapping the single TemplateEngineBase
     * metadata cache, which it proxies. Previously this EXTENDED the base, so TemplateEngineServer.Instance
     * was a SECOND BaseEngine singleton that loaded a full second copy of the `Template_Metadata` dataset
     * (a silent double dataset-load — it never tripped the duplicate-RunView telemetry, but doubled memory).
     */
    private get base(): TemplateEngineBase {
        return TemplateEngineBase.Instance;
    }

    /** Server-side context user, captured on Config() and settable directly (mirrors AIEngine). */
    private _contextUser?: UserInfo;
    private _oneTimeLoadingComplete: boolean = false;
    private _configuredOnce: boolean = false;

    /**
     * Loads the single TemplateEngineBase metadata cache, then (re)initializes the render layer. The base
     * runs its own AdditionalLoading (associating content/params with each template) inside its Config();
     * afterwards we drop any stale compiled templates when the base cache actually (re)loaded and
     * one-time-initialize the nunjucks environment.
     *
     * NOTE: when this extended the base, the nunjucks setup lived in an AdditionalLoading() override that
     * the base's Load() invoked. Under composition the base's Load() calls the BASE's AdditionalLoading,
     * not ours, so we drive the render-layer init explicitly here after the cache is loaded.
     */
    public async Config(forceRefresh?: boolean, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<void> {
        if (contextUser) {
            this._contextUser = contextUser;
        }
        const shouldClearCache = !this._configuredOnce || Boolean(forceRefresh) || !this.base.Loaded;
        await this.base.Config(forceRefresh, contextUser, provider);
        this._configuredOnce = true;
        if (shouldClearCache) {
            this.ClearTemplateCache(); // base templates (re)loaded — drop any stale compiled templates
        }
        this.ensureNunjucksInitialized(contextUser);
    }

    /** One-time nunjucks environment + registered-extension setup. */
    private ensureNunjucksInitialized(contextUser?: UserInfo): void {
        if (this._oneTimeLoadingComplete) {
            return;
        }
        HardenNunjucksRuntime();

        this._templateLoader = new TemplateEntityLoader();
        this._nunjucksEnv = this.createConfiguredNunjucksEnv(true);
        this._nunjucksEnvNoAutoescape = undefined; // rebound lazily against the fresh loader on next no-autoescape render
        this._nunjucksEnvRawTemplates = undefined;
        this.registerExtensions(this._nunjucksEnv, contextUser);
        this.ClearTemplateCache();
        this._oneTimeLoadingComplete = true;
    }

    /**
     * Registers every {@link TemplateExtensionBase} subclass with the given environment.
     */
    private registerExtensions(env: nunjucks.Environment, contextUser?: UserInfo): void {
        const extensions = MJGlobal.Instance.ClassFactory.GetAllRegistrations(TemplateExtensionBase);
        if (extensions && extensions.length > 0) {
            for (const ext of extensions) {
                const SubClassConstructor = ext.SubClass as new (contextUser: UserInfo) => TemplateExtensionBase;
                const instance = new SubClassConstructor(contextUser!);
                if (ext.Key) {
                    env.addExtension(ext.Key, instance);
                }
            }
        }
    }

    /** True once the underlying TemplateEngineBase cache has loaded. */
    public get Loaded(): boolean { return this.base.Loaded; }
    public get ContextUser(): UserInfo { return this._contextUser ?? this.base.ContextUser; }
    public set ContextUser(value: UserInfo) { this._contextUser = value; }

    // ── Proxied cached collections + lookup (single source of truth: TemplateEngineBase.Instance) ──
    public get Templates(): MJTemplateEntityExtended[] { return this.base.Templates; }
    public get TemplateContentTypes(): MJTemplateContentTypeEntity[] { return this.base.TemplateContentTypes; }
    public get TemplateCategories(): MJTemplateCategoryEntity[] { return this.base.TemplateCategories; }
    public get TemplateContents(): MJTemplateContentEntity[] { return this.base.TemplateContents; }
    public get TemplateParams(): MJTemplateParamEntity[] { return this.base.TemplateParams; }
    public FindTemplate(templateName: string): MJTemplateEntityExtended { return this.base.FindTemplate(templateName); }
    public FindTemplateByID(templateId: string): MJTemplateEntityExtended | undefined { return this.base.Templates.find(t => UUIDsEqual(t.ID, templateId)); }

    public SetupNunjucks(): void {
        this._oneTimeLoadingComplete = false;
        this.ensureNunjucksInitialized(this._contextUser);
    }

    private _nunjucksEnv: nunjucks.Environment;
    /** Ad-hoc raw renders share the same guards, filters and registered tags as escaped renders. */
    private _nunjucksEnvNoAutoescape?: nunjucks.Environment;
    /** Environment with autoescape off and the registered extensions, for {@link RenderTemplate} with `autoescape: false`. Created lazily. */
    private _nunjucksEnvRawTemplates?: nunjucks.Environment;
    private _templateLoader: TemplateEntityLoader;

    /**
     * Builds a Nunjucks environment bound to the shared template loader with our custom filters applied.
     * Single source of truth for env construction so the autoescape and no-autoescape environments never drift.
     * @param autoescape whether the environment HTML-escapes rendered output
     */
    private createConfiguredNunjucksEnv(autoescape: boolean): nunjucks.Environment {
        // SECURITY: dev must stay false — nunjucks dev mode includes full stack traces in
        // rendering errors, which can leak server internals to whoever sees template output.
        const env = new nunjucks.Environment(this._templateLoader, { autoescape, dev: false });
        this.addCustomFilters(env);
        return env;
    }

    /**
     * Adds custom filters to the given Nunjucks environment
     * @param env the environment to register the filters on
     */
    private addCustomFilters(env: nunjucks.Environment): void {
        // Add a json filter for converting objects to JSON strings
        // This is similar to the built-in 'dump' filter but with more control
        env.addFilter('json', (obj: object, indent: number = 2) => {
            try {
                return JSON.stringify(obj, null, indent);
            } catch (error) {
                return '[Error serializing to JSON: ' + error.message + ']';
            }
        });

        // Add a jsoninline filter for compact JSON output
        env.addFilter('jsoninline', (obj: object) => {
            try {
                return JSON.stringify(obj);
            } catch (error) {
                return '[Error serializing to JSON: ' + error.message + ']';
            }
        });

        // Add a jsonparse filter for parsing JSON strings
        env.addFilter('jsonparse', (str: string) => {
            try {
                return JSON.parse(str);
            } catch (error) {
                return str; // Return original string if parsing fails
            }
        });
    }

    /**
     * Compiled templates per environment, then per template content ID, so a raw compile is never served to an
     * escaping render. Tracks `sourceText` so in-place `AutoRefresh` updates to `TemplateText` recompile automatically.
     */
    private _templateCache = new WeakMap<nunjucks.Environment, Map<string, StoredCachedTemplateEntry>>();

    /**
     * Bounded LRU cache for ad-hoc templates rendered via {@link RenderTemplateSimple}.
     * Keyed by `${autoescape ? '1:' : '0:'}${templateText}`.
     */
    private static readonly MAX_SIMPLE_TEMPLATE_CACHE_SIZE = 2000; // Bound retained ad-hoc sources across requests.
    private _simpleTemplateCache: Map<string, SimpleCachedTemplateEntry> = new Map<string, SimpleCachedTemplateEntry>();


    public AddTemplate(templateEntity: MJTemplateEntityExtended) {
        this.ensureNunjucksInitialized();
        this._templateLoader.AddTemplate(templateEntity.ID, templateEntity);
    }
 
    
    /**
     * Renders a template with the given data.
     * @param templateEntity the template object to render
     * @param templateContent the template content item (within the template)
     * @param data
     * @param SkipValidation if true, validation is skipped entirely (or reduced to warnings depending on SuppressWarnings)
     * @param SuppressWarnings if true AND SkipValidation is true, no validation warnings are logged. When SkipValidation is true but SuppressWarnings is false, validation issues are logged as non-fatal warnings. Defaults to false.
     * @param options `autoescape` (default `true`) toggles HTML escaping; pass `false` when the output is plain text for
     *   a model, where `Affineur & Owner` must not become `Affineur &amp; Owner`
     */
    public async RenderTemplate(templateEntity: MJTemplateEntityExtended, templateContent: MJTemplateContentEntity, data?: TemplateData, SkipValidation?: boolean, SuppressWarnings?: boolean, options?: TemplateRenderOptions): Promise<TemplateRenderResult> {
        try {
            const resolvedData: TemplateData = data ?? {};
            if (!templateContent) {
                return {
                    Success: false,
                    Output: null,
                    Message: 'templateContent variable is required'
                };
            }

            if (!templateEntity?.ID?.trim()) throw new Error('Missing template ID');
            const user = this.resolveRenderUser(options);
            if (user && !user.ID?.trim()) {
                throw new Error('Missing render user ID');
            }
            if (!templateContent.TemplateText) {
                return {
                    Success: false,
                    Output: null,
                    Message: 'TemplateContent.TemplateText variable is required'
                };
            }

            if (templateEntity?.IsActive === false || templateContent.IsActive === false) {
                throw new Error('Inactive template or content');
            }
            if (templateContent.TemplateID && !UUIDsEqual(templateContent.TemplateID, templateEntity.ID)) {
                throw new Error('Content belongs to a different template');
            }
            this.ensureNunjucksInitialized();
            if (!SkipValidation) {
                // Validate using content-specific parameters
                const valResult = templateEntity.ValidateTemplateInput(resolvedData, templateContent.ID);
                if (!valResult.Success) {
                    return {
                        Success: false,
                        Output: null,
                        Message: valResult.Errors.map((error: ValidationErrorInfo) => {
                            return error.Message;
                        }).join(', ')
                    };
                }
            }
            else if (!SuppressWarnings) {
                // SkipValidation is true but SuppressWarnings is false — log warnings for missing required params without blocking rendering
                const valResult = templateEntity.ValidateTemplateInput(resolvedData, templateContent.ID);
                if (!valResult.Success) {
                    const warningMessages = valResult.Errors
                        .filter((error: ValidationErrorInfo) => error.Type === 'Failure')
                        .map((error: ValidationErrorInfo) => error.Message)
                        .join(', ');
                    if (warningMessages.length > 0) {
                        LogStatus(`Template validation warnings (non-fatal) for template "${templateEntity.Name}": ${warningMessages}`);
                    }
                }
            }
            
            // Merge default values from parameters applicable to this content
            const mergedData = this.mergeDefaultValues(templateEntity, templateContent.ID, resolvedData);
     
            const env = options?.autoescape === false ? this.getRawTemplateEnv() : this._nunjucksEnv;
            const entry = this.getNunjucksTemplateEntry(templateContent.ID, templateContent.TemplateText, true, env);
            const result = await this.renderEntry(entry, mergedData, options, templateEntity.ID, templateContent.Type);
            return {
                Success: true,
                Output: result,
                Message: undefined
            }; 
        }
        catch (e) {
            return {
                Success: false,
                Output: null,
                Message: e.message
            };
        }
    }

    /**
     * Simple rendering utilty method. Use this to render any valid Nunjucks Template within the Nunjucks environment created by the Template Engine
     * without having to use the stored metadata (Templates/Template Contents/Template Params/etc) within the MJ database. This is useful when you have 
     * a template that is stored elsewhere or dynamically created and you just want to render it with some data.
     * @param templateText
     * @param data
     * @param options optional render controls. `autoescape` (default `true`) toggles HTML-entity escaping — pass
     *   `false` for plain-text contexts such as email subject lines, where `Acme & Co` must not become `Acme &amp; Co`.
     * @returns
     */
    public async RenderTemplateSimple(templateText: string, data?: TemplateData, options?: TemplateRenderOptions): Promise<TemplateRenderResult> {
        try {
            const resolvedData: TemplateData = data ?? {};
            this.ensureNunjucksInitialized();
            const autoescape = options?.autoescape ?? true;
            if (options?.ResolveDocumentSlot) {
                // The filter closes over a single record and principal and must never enter a shared cache.
                const resolve = options.ResolveDocumentSlot;
                const env = this.createConfiguredNunjucksEnv(autoescape);
                this.registerExtensions(env, options.ContextUser);
                env.addFilter('documentSlot', (index: number, callback: nunjucks.Callback<Error, string>) => {
                    void resolve(index).then(value => callback(null, value), error => callback(error, null)).catch(RejectRender);
                }, true);
                const entry = this.buildTemplateEntry(templateText, env);
                return { Success: true, Output: await this.renderEntry(entry, resolvedData, options) };
            }
            const cacheKey = `${autoescape ? '1:' : '0:'}${templateText}`;
            let entry = this._simpleTemplateCache.get(cacheKey);
            if (entry) {
                // Only pay delete+set LRU refresh cost once the cache passes half capacity
                if (this._simpleTemplateCache.size >= (TemplateEngineServer.MAX_SIMPLE_TEMPLATE_CACHE_SIZE >> 1)) {
                    this._simpleTemplateCache.delete(cacheKey);
                    this._simpleTemplateCache.set(cacheKey, entry);
                }
            } else {
                const env = this.getSimpleRenderEnv(autoescape);
                entry = this.buildTemplateEntry(templateText, env);
                if (this._simpleTemplateCache.size >= TemplateEngineServer.MAX_SIMPLE_TEMPLATE_CACHE_SIZE) {
                    const oldestKey = this._simpleTemplateCache.keys().next().value;
                    if (oldestKey !== undefined) {
                        this._simpleTemplateCache.delete(oldestKey);
                    }
                }
                this._simpleTemplateCache.set(cacheKey, entry);
            }
            const result = await this.renderEntry(entry, resolvedData, options);
            return {
                Success: true,
                Output: result,
                Message: undefined
            };
        }
        catch (e) {
            LogError(e);
            return {
                Success: false,
                Output: null,
                Message: e.message
            };
        }
    }


    /**
     * This method is responsible for creating a new Nunjucks template, caching it, and returning it.
     * If the templateContentId already had a template created, it will return that template from the cache.
     * @param templateId - must be provided if you want to cache the template, if not provided the template will not be cached
     * @param templateText 
     * @param cacheTemplate - if true, the template will be cached, otherwise it will not be cached
     * @param env the environment to compile against; defaults to the shared autoescape environment
     */
    protected getNunjucksTemplate(templateContentId: string, templateText: string, cacheTemplate: boolean, env: nunjucks.Environment = this._nunjucksEnv): nunjucks.Template {
        return this.getNunjucksTemplateEntry(templateContentId, templateText, cacheTemplate, env).template;
    }

    /** Compiles a Nunjucks template into a cached entry tied to its source text. */
    private buildTemplateEntry(templateText: string, env: nunjucks.Environment): StoredCachedTemplateEntry {
        return {
            template: this.createNunjucksTemplate(templateText, env),
            sourceText: templateText,
        };
    }

    /**
     * Returns the cached compiled template entry, recompiling automatically when `templateText` changes.
     */
    private getNunjucksTemplateEntry(templateContentId: string, templateText: string, cacheTemplate: boolean, env: nunjucks.Environment): SimpleCachedTemplateEntry {
        if (templateContentId && cacheTemplate) {
            const key = IsValidUUID(templateContentId) ? NormalizeUUID(templateContentId) : templateContentId;
            let envCache = this._templateCache.get(env);
            if (!envCache) {
                envCache = new Map<string, StoredCachedTemplateEntry>();
                this._templateCache.set(env, envCache);
            }
            const cached = envCache.get(key);
            if (cached && cached.sourceText === templateText) {
                return cached;
            }
            const entry = this.buildTemplateEntry(templateText, env);
            envCache.set(key, entry);
            return entry;
        }
        else {
            // we don't have a template ID which means this is a dynamic template, and so we don't want to do
            // anything with the cache, we just create a new nunjucks template and return it
            return this.buildTemplateEntry(templateText, env);
        }
    }

    /**
     * Simple utility method to create a new Nunjucks template object and bind it to a Nunjucks environment.
     * @param templateText
     * @param env the environment to bind to; defaults to the shared autoescape environment
     * @returns
     */
    protected createNunjucksTemplate(templateText: string, env: nunjucks.Environment = this._nunjucksEnv): nunjucks.Template {
        return new nunjucks.Template(templateText, env);
    }

    /**
     * Resolves the Nunjucks environment for an ad-hoc {@link RenderTemplateSimple} render. The autoescape:false
     * variant is created lazily on first use and cached, so callers that never opt out pay nothing.
     * @param autoescape whether the returned environment HTML-escapes output
     */
    private getSimpleRenderEnv(autoescape: boolean): nunjucks.Environment {
        if (autoescape) {
            return this._nunjucksEnv;
        }
        if (!this._nunjucksEnvNoAutoescape) {
            this._nunjucksEnvNoAutoescape = this.createConfiguredNunjucksEnv(false);
            this.registerExtensions(this._nunjucksEnvNoAutoescape, this._contextUser);
        }
        return this._nunjucksEnvNoAutoescape;
    }

    /** The environment for {@link RenderTemplate} with `autoescape: false`, built on first use with the registered extensions. */
    private getRawTemplateEnv(): nunjucks.Environment {
        if (!this._nunjucksEnvRawTemplates) {
            this._nunjucksEnvRawTemplates = this.createConfiguredNunjucksEnv(false);
            this.registerExtensions(this._nunjucksEnvRawTemplates, this._contextUser);
        }
        return this._nunjucksEnvRawTemplates;
    }

    private renderEntry(entry: SimpleCachedTemplateEntry, data: TemplateData,
                        options?: TemplateRenderOptions, templateID?: string, contentType?: string): Promise<string> {
        HardenNunjucksRuntime();
        const parent = CurrentRenderScope();
        const user = this.resolveRenderUser(options);
        const provider = options?.Provider ?? parent?.Principal?.Provider ?? (user && this.base.ProviderToUse);
        const budget = parent?.Budget ?? new TemplateRenderBudget(options?.Limits);
        const ancestors = parent?.Ancestors ?? Object.freeze([]);
        if (parent && templateID) budget.ReserveEmbed(templateID, ancestors);
        const scope: ActiveRenderScope = {
            closed: false, parent,
            Principal: user && provider ? { User: user, Provider: provider } : undefined,
            Ancestors: templateID ? Object.freeze([...ancestors, templateID]) : ancestors,
            ContentType: contentType ?? parent?.ContentType,
            Budget: budget,
        };
        const close = () => {
            scope.closed = true;
            if (!parent) budget.Close();
        };
        return RunInRenderScope(scope, user, () =>
            budget.WithinDeadline(() => this.renderTemplateAsync(entry.template, data, user))
                .then(output => { budget.AccountOutput(output); return output; })
                .finally(close)
        );
    }

    /** Clears the compiled-template cache. */
    public ClearTemplateCache() {
        this._templateCache = new WeakMap<nunjucks.Environment, Map<string, StoredCachedTemplateEntry>>();
        this._simpleTemplateCache.clear();
    }

    /**
     * The user a render runs as: the one the caller passed, else the user of the render this one is
     * nested in. There is no fallback to this engine's context user: that is whoever last configured
     * the process-wide engine, so it may be another request's user. A render with no user runs its
     * extensions with no user, and an extension that needs one fails the render with an error rather
     * than run as nobody (an `{% AIPrompt %}` tag does). Every server caller should pass `ContextUser`.
     */
    private resolveRenderUser(options?: TemplateRenderOptions): UserInfo | undefined {
        return options?.ContextUser ?? CurrentTemplateRenderUser();
    }

    /**
     * Promisifies the Nunjucks template rendering process.
     * @param template the Nunjucks template object
     * @param data the data to render the template with
     * @param renderUser the user registered extensions act for during this render
     */
    protected async renderTemplateAsync(template: nunjucks.Template, data: TemplateData, renderUser?: UserInfo): Promise<string> {
        HardenNunjucksRuntime(); // no-op unless something replaced a guarded nunjucks hook
        return RunAsTemplateRenderUser(renderUser ?? this.resolveRenderUser(), () => this.renderInCurrentScope(template, data));
    }

    /** Renders `template` with `data`, inside the caller's render-user scope. */
    private renderInCurrentScope(template: nunjucks.Template, data: TemplateData): Promise<string> {
        return new Promise((resolve, reject) => {
            WithRenderFailureHandler(reject, () => template.render(data, (err, result) => {
                if (err) {
                    reject(err);
                } else {
                    resolve(result!);
                }
            }));
        });
    }

    /**
     * Merges default values from template parameters with the provided data.
     * Content-specific parameters take precedence over global parameters when both define the same parameter name.
     * 
     * @param templateEntity - The template entity containing parameter definitions
     * @param contentId - The ID of the template content being rendered
     * @param data - The input data provided by the caller
     * @returns A new object containing merged data with defaults applied
     * 
     * @remarks
     * - Only applies defaults for parameters that are not already present in the input data
     * - Handles all parameter types: Scalar, Array, Object, Record, Entity
     * - Content-specific parameter defaults override global parameter defaults
     */
    protected mergeDefaultValues(templateEntity: MJTemplateEntityExtended, contentId: string, data: TemplateData): TemplateData {
        // Create a shallow copy of the input data
        const mergedData = { ...data };
        
        // Get all parameters applicable to this content
        const params = templateEntity.GetParametersForContent(contentId);
        if (!params || params.length === 0) {
            return mergedData;
        }
        
        // Group parameters by name to handle precedence
        const paramsByName = new Map<string, MJTemplateParamEntity>();
        
        // First add global parameters, then override with content-specific parameters
        for (let i = 0; i < params.length; i++) {
            const p = params[i];
            if (!p.TemplateContentID) {
                paramsByName.set(p.Name, p);
            }
        }
        for (let i = 0; i < params.length; i++) {
            const p = params[i];
            if (p.TemplateContentID && UUIDsEqual(p.TemplateContentID, contentId)) {
                paramsByName.set(p.Name, p);
            }
        }
        
        // Apply default values for missing parameters
        paramsByName.forEach((param, name) => {
            // Only apply default if the parameter is not already provided
            if (mergedData[name] === undefined && param.DefaultValue !== null && param.DefaultValue !== undefined) {
                try {
                    // Handle different parameter types
                    switch (param.Type) {
                        case 'Array':
                        case 'Object':
                        case 'Record':
                        case 'Entity':
                            // Try to parse as JSON for complex types
                            try {
                                mergedData[name] = JSON.parse(param.DefaultValue);
                            } catch {
                                // If not valid JSON, use as-is
                                mergedData[name] = param.DefaultValue;
                            }
                            break;
                        
                        case 'Scalar':
                        default:
                            // For scalar types, use the value directly
                            mergedData[name] = param.DefaultValue;
                            break;
                    }
                } catch (error) {
                    // Log warning but continue - don't fail the entire render
                    LogError(`Failed to apply default value for parameter '${name}': ${error.message}`);
                }
            }
        });
        
        return mergedData;
    }
}
