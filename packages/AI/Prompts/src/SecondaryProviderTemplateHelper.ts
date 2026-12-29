/**
 * @fileoverview Secondary-provider template loading, literal include expansion, and provider-binding
 * detection for multi-database MJ deployments (Astra R12-H5/H6/H7; Opus R12-H2/H3).
 *
 * Ensures that when `AIPromptRunner` or `AIDecisionRunner` executes against a database provider
 * distinct from the process-wide `AIEngine` / `TemplateEngineServer` singletons, templates (root,
 * child prompts, relocated specializations, literal `{% include %}` / `{% template %}` partials,
 * and native-tool rerenders) load strictly from active rows on the executing provider, and nested
 * global-engine prompts (`LLMDecision`, AI `Repair JSON`, `ResultSelector`) fail closed instead of
 * escaping secondary-provider isolation.
 *
 * @module @memberjunction/ai-prompts
 */

import { LogError, RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type { MJTemplateContentEntity, MJTemplateEntity, MJTemplateEntityExtended, MJTemplateParamEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import { TemplateEngineServer } from '@memberjunction/templates';
import { TemplateEngineBase } from '@memberjunction/templates-base-types';

/** Maximum recursion depth when expanding literal nested `{% include %}` / `{% template %}` directives on a secondary provider. */
const MAX_SECONDARY_TEMPLATE_INCLUDE_DEPTH = 10; // prevents runaway/cyclic expansion while covering deep hierarchical prompt layouts

const LITERAL_INCLUDE_OR_TEMPLATE_TAG_RE = /\{%-?\s*(?:include|template)\s+(['"])([^'"]+)\1\s*-?%\}/g;
const NUNJUCKS_COMMENT_BLOCK_RE = /\{#[\s\S]*?#\}/g;
const RAW_OR_VERBATIM_BLOCK_RE = /\{%-?\s*(raw|verbatim)\s*-?%\}[\s\S]*?\{%-?\s*end\1\s*-?%\}/gi;
const NUNJUCKS_TAG_OPEN_RE = /\{%-?\s*([A-Za-z_][A-Za-z0-9_-]*)?/g;

/**
 * Known-safe pure Nunjucks built-in control/formatting tags permitted after literal include expansion
 * on a secondary provider. Disallows `{% AIPrompt %}`, custom extensions, dynamic `include`/`template`,
 * `extends`, `import`, `from`, and any unclosed `raw`/`verbatim` tags (Opus R13-M1).
 */
const SAFE_SECONDARY_NUNJUCKS_TAGS: ReadonlySet<string> = new Set([
    'if',
    'elif',
    'elseif',
    'else',
    'endif',
    'for',
    'endfor',
    'set',
    'endset',
    'macro',
    'endmacro',
    'call',
    'endcall',
    'filter',
    'endfilter',
    'with',
    'endwith',
    'block',
    'endblock',
    'spaceless',
    'endspaceless',
]);

/**
 * Returns `true` when `provider` refers to a different database connection than the one `engine`
 * is currently bound to (same logic across `AIEngine` and `TemplateEngineBase` / `TemplateEngineServer`).
 */
export function IsSecondaryProviderRelativeToEngine(
    engine: object | null | undefined,
    provider: IMetadataProvider | null | undefined,
): boolean {
    if (!engine || !provider) {
        return false;
    }
    // Opus R13-H1: TemplateEngineServer composes TemplateEngineBase without exposing ProviderToUse;
    // unwrap to TemplateEngineBase.Instance so single-DB runs compare against the actual bound provider.
    const isTemplateEngineServer =
        (typeof TemplateEngineServer === 'function' && engine instanceof TemplateEngineServer) ||
        (TemplateEngineServer != null && engine === TemplateEngineServer.Instance);
    const effectiveEngine = isTemplateEngineServer ? TemplateEngineBase.Instance : engine;
    const directBound = (effectiveEngine as { readonly ProviderToUse?: IMetadataProvider | null }).ProviderToUse ?? null;
    const baseBound =
        (effectiveEngine as { readonly Base?: { readonly ProviderToUse?: IMetadataProvider | null } }).Base?.ProviderToUse ?? null;
    const bound = directBound ?? baseBound;
    if (!bound) {
        const isLoaded = (effectiveEngine as { readonly Loaded?: boolean }).Loaded;
        if (isLoaded === false) {
            return false;
        }
        return Boolean(provider.InstanceConnectionString?.trim());
    }
    if (bound === provider) {
        return false;
    }
    const boundConn = bound.InstanceConnectionString?.trim();
    const reqConn = provider.InstanceConnectionString?.trim();
    if (boundConn && reqConn) {
        return boundConn !== reqConn;
    }
    return true;
}

type ActiveTemplateContentRow = Pick<MJTemplateContentEntity, 'ID' | 'TemplateID' | 'Priority' | 'TemplateText' | 'IsActive'>;
type SecondaryTemplateRow = Pick<MJTemplateEntity, 'ID' | 'Name' | 'IsActive' | 'Description' | 'UserPrompt' | 'CategoryID'>;
export type SecondaryTemplateParamRow = Pick<MJTemplateParamEntity, 'ID' | 'TemplateID' | 'TemplateContentID' | 'Name' | 'DefaultValue' | 'Type' | 'IsRequired'>;

export interface LoadedSecondaryProviderTemplate {
    readonly TemplateID: string;
    readonly TemplateName: string;
    readonly Text: string;
    readonly TemplateRecord: SecondaryTemplateRow;
    readonly ContentRecord: ActiveTemplateContentRow;
    readonly ContentRows: ReadonlyArray<ActiveTemplateContentRow>;
    readonly Params: ReadonlyArray<SecondaryTemplateParamRow>;
}

export interface ExpandedSecondaryProviderTemplate {
    readonly TemplateID: string;
    readonly TemplateName: string;
    readonly ExpandedText: string;
    readonly TemplateRecord: SecondaryTemplateRow;
    readonly ContentRecord: ActiveTemplateContentRow;
    readonly ContentRows: ReadonlyArray<ActiveTemplateContentRow>;
    readonly Params: ReadonlyArray<SecondaryTemplateParamRow>;
}

/**
 * Constructs a complete `MJTemplateEntityExtended`-compatible policy validation object carrying
 * `Content` and `Params` arrays so `CanRenderTemplate` overrides (e.g. `WorkflowPreviewPricing`)
 * inspecting `template.Content.every(...)` work identically on secondary providers (Astra R15-M5).
 */
export function BuildSecondaryTemplatePolicyEntity(
    loaded: Pick<ExpandedSecondaryProviderTemplate, 'TemplateRecord' | 'ContentRecord' | 'ContentRows' | 'Params'>,
): MJTemplateEntityExtended {
    const contentRows = loaded.ContentRows.length > 0 ? [...loaded.ContentRows] : [loaded.ContentRecord];
    return {
        ...loaded.TemplateRecord,
        Content: contentRows,
        Params: [...loaded.Params],
    } as unknown as MJTemplateEntityExtended;
}

/**
 * Ensures `TemplateEngineServer`'s Nunjucks environment (with custom `json`, `jsoninline`, `jsonparse`
 * filters) is initialized for ad-hoc secondary rendering WITHOUT calling `Config()` against the
 * primary database (Opus R14-L4).
 */
export function EnsureSecondaryTemplateNunjucksReady(engine: TemplateEngineServer): void {
    const raw = engine as unknown as { _nunjucksEnv?: unknown; SetupNunjucks?: () => void };
    if (!raw._nunjucksEnv && typeof raw.SetupNunjucks === 'function') {
        raw.SetupNunjucks();
    }
}

/**
 * Merges declared `MJ: Template Params` default values from the secondary provider into `data`
 * using the exact global-then-content-specific precedence of `TemplateEngineServer.mergeDefaultValues`
 * (Astra R14-M2 / Opus R14-L3).
 */
export function ApplySecondaryTemplateParamDefaults(
    params: ReadonlyArray<SecondaryTemplateParamRow>,
    contentId: string,
    data: Record<string, unknown>,
): Record<string, unknown> {
    const mergedData: Record<string, unknown> = { ...data };
    if (!params || params.length === 0) {
        return mergedData;
    }
    const paramsByName = new Map<string, SecondaryTemplateParamRow>();
    for (const p of params) {
        if (!p.TemplateContentID) {
            paramsByName.set(p.Name, p);
        }
    }
    for (const p of params) {
        if (p.TemplateContentID && UUIDsEqual(p.TemplateContentID, contentId)) {
            paramsByName.set(p.Name, p);
        }
    }
    paramsByName.forEach((param, name) => {
        if (mergedData[name] === undefined && param.DefaultValue !== null && param.DefaultValue !== undefined) {
            try {
                switch (param.Type) {
                    case 'Array':
                    case 'Object':
                    case 'Record':
                    case 'Entity':
                        try {
                            mergedData[name] = JSON.parse(param.DefaultValue);
                        } catch {
                            mergedData[name] = param.DefaultValue;
                        }
                        break;
                    case 'Scalar':
                    default:
                        mergedData[name] = param.DefaultValue;
                        break;
                }
            } catch (error: unknown) {
                LogError(`ApplySecondaryTemplateParamDefaults: failed applying default for '${name}': ${error instanceof Error ? error.message : String(error)}`);
            }
        }
    });
    return mergedData;
}

function pickHighestPriorityActiveTemplateContent(
    rows: ReadonlyArray<ActiveTemplateContentRow>,
): ActiveTemplateContentRow | null {
    // Astra R13-M1: require strict boolean IsActive === true (never admit absent/null activation).
    const usable = rows.filter(
        (r) => r.IsActive === true && typeof r.TemplateText === 'string' && r.TemplateText.length > 0,
    );
    if (usable.length === 0) {
        return null;
    }
    const sorted = [...usable].sort((a, b) => (a.Priority ?? 1) - (b.Priority ?? 1));
    return sorted[0] ?? null;
}

/**
 * Loads the highest-priority active `MJ: Template Contents` text for a template identified by `ID`
 * or `Name` strictly from `provider`, requiring both `MJ: Templates` and `MJ: Template Contents`
 * metadata and strict boolean `IsActive === true` on both records (Astra R12-H7 / R13-M1).
 */
export async function LoadRawSecondaryProviderTemplateText(
    provider: IMetadataProvider,
    contextUser: UserInfo | undefined,
    lookup: { readonly ID?: string; readonly Name?: string },
): Promise<LoadedSecondaryProviderTemplate | null> {
    if (!provider.EntityByName?.('MJ: Templates') || !provider.EntityByName?.('MJ: Template Contents')) {
        throw new Error(
            `Secondary-provider template lookup refused: executing provider lacks required 'MJ: Templates' or 'MJ: Template Contents' metadata.`,
        );
    }
    const rv = RunView.FromMetadataProvider(provider);
    let templateId = lookup.ID?.trim() || '';
    let templateName = lookup.Name?.trim() || templateId;
    let templateRecord: SecondaryTemplateRow | null = null;

    if (!templateId && lookup.Name?.trim()) {
        const tmplRes = await rv.RunView<SecondaryTemplateRow>(
            {
                EntityName: 'MJ: Templates',
                Fields: ['ID', 'Name', 'IsActive', 'Description', 'UserPrompt', 'CategoryID'],
                ExtraFilter: `Name = '${EscapeSQLString(lookup.Name.trim())}'`,
                MaxRows: 5,
                BypassCache: true,
                ResultType: 'simple',
            },
            contextUser,
        );
        if (!tmplRes.Success) {
            throw new Error(
                `Secondary-provider template lookup failed for '${lookup.Name}': ${tmplRes.ErrorMessage ?? 'unknown error'}.`,
            );
        }
        const activeTemplate = (tmplRes.Results ?? []).find((t) => t.IsActive === true);
        if (!activeTemplate?.ID) {
            return null;
        }
        templateId = activeTemplate.ID;
        templateName = activeTemplate.Name ?? lookup.Name;
        templateRecord = activeTemplate;
    } else if (templateId) {
        const tmplRes = await rv.RunView<SecondaryTemplateRow>(
            {
                EntityName: 'MJ: Templates',
                Fields: ['ID', 'Name', 'IsActive', 'Description', 'UserPrompt', 'CategoryID'],
                ExtraFilter: `ID = '${EscapeSQLString(templateId)}'`,
                MaxRows: 1,
                BypassCache: true,
                ResultType: 'simple',
            },
            contextUser,
        );
        if (!tmplRes.Success) {
            throw new Error(
                `Secondary-provider template lookup failed for ID '${templateId}': ${tmplRes.ErrorMessage ?? 'unknown error'}.`,
            );
        }
        const hit = (tmplRes.Results ?? [])[0];
        // Astra R12-H7 / R13-M1: Require an existing MJ: Templates record with strict IsActive === true.
        if (!hit || hit.IsActive !== true) {
            return null;
        }
        if (hit.Name) {
            templateName = hit.Name;
        }
        templateRecord = hit;
    }

    if (!templateId || !templateRecord) {
        return null;
    }

    const contentRes = await rv.RunView<ActiveTemplateContentRow>(
        {
            EntityName: 'MJ: Template Contents',
            Fields: ['ID', 'TemplateID', 'Priority', 'TemplateText', 'IsActive'],
            ExtraFilter: `TemplateID = '${EscapeSQLString(templateId)}'`,
            IgnoreMaxRows: true,
            BypassCache: true,
            ResultType: 'simple',
        },
        contextUser,
    );
    if (!contentRes.Success) {
        throw new Error(
            `Secondary-provider template content lookup failed for '${templateName}' (${templateId}): ${contentRes.ErrorMessage ?? 'unknown error'}.`,
        );
    }
    const allContentRows = Array.isArray(contentRes.Results) ? contentRes.Results : [];
    const chosen = pickHighestPriorityActiveTemplateContent(allContentRows);
    if (!chosen) {
        return null;
    }
    // Astra R14-M2 / Opus R14-L3: Load template parameters from the executing secondary provider
    // so declared parameter defaults resolve identically to primary TemplateEngine rendering.
    let templateParams: SecondaryTemplateParamRow[] = [];
    if (provider.EntityByName?.('MJ: Template Params')) {
        const paramRes = await rv.RunView<SecondaryTemplateParamRow>(
            {
                EntityName: 'MJ: Template Params',
                Fields: ['ID', 'TemplateID', 'TemplateContentID', 'Name', 'DefaultValue', 'Type', 'IsRequired'],
                ExtraFilter: `TemplateID = '${EscapeSQLString(templateId)}'`,
                IgnoreMaxRows: true,
                BypassCache: true,
                ResultType: 'simple',
            },
            contextUser,
        );
        if (!paramRes.Success) {
            throw new Error(
                `Secondary-provider template params lookup failed for '${templateName}' (${templateId}): ${paramRes.ErrorMessage ?? 'unknown error'}.`,
            );
        }
        templateParams = Array.isArray(paramRes.Results) ? paramRes.Results : [];
    }
    return {
        TemplateID: templateId,
        TemplateName: templateName,
        Text: chosen.TemplateText,
        TemplateRecord: templateRecord,
        ContentRecord: chosen,
        ContentRows: allContentRows,
        Params: templateParams,
    };
}

function collectCommentAndRawSpans(text: string): Array<{ readonly start: number; readonly end: number }> {
    // Opus R14-L2: Collect Nunjucks comment blocks FIRST so a `{% raw %}` marker inside `{# ... #}`
    // can NEVER pair with a later `{% endraw %}` to hide a real `{% AIPrompt %}` or dynamic include!
    const commentSpans: Array<{ readonly start: number; readonly end: number }> = [];
    NUNJUCKS_COMMENT_BLOCK_RE.lastIndex = 0;
    let cm: RegExpExecArray | null;
    while ((cm = NUNJUCKS_COMMENT_BLOCK_RE.exec(text)) !== null) {
        commentSpans.push({ start: cm.index, end: cm.index + cm[0].length });
    }
    // Mask comment bodies with spaces of identical length so raw-block regex offsets stay aligned with `text`.
    let masked = text;
    if (commentSpans.length > 0) {
        const chars = text.split('');
        for (const span of commentSpans) {
            for (let i = span.start; i < span.end; i++) {
                chars[i] = ' ';
            }
        }
        masked = chars.join('');
    }
    const rawSpans: Array<{ readonly start: number; readonly end: number }> = [];
    RAW_OR_VERBATIM_BLOCK_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = RAW_OR_VERBATIM_BLOCK_RE.exec(masked)) !== null) {
        rawSpans.push({ start: match.index, end: match.index + match[0].length });
    }
    return [...commentSpans, ...rawSpans];
}

function assertOnlySafeSecondaryTemplateTags(expanded: string, promptName: string): void {
    // Opus R14-L2: Strip comments FIRST (rejecting unclosed comments), then strip real raw/verbatim blocks.
    const withoutComments = expanded.replace(NUNJUCKS_COMMENT_BLOCK_RE, '');
    if (withoutComments.includes('{#')) {
        throw new Error(
            `Secondary-provider template rendering for prompt '${promptName}' contains an unclosed Nunjucks comment tag '{#'.`,
        );
    }
    const stripped = withoutComments.replace(RAW_OR_VERBATIM_BLOCK_RE, '');
    NUNJUCKS_TAG_OPEN_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = NUNJUCKS_TAG_OPEN_RE.exec(stripped)) !== null) {
        const tag = (match[1] ?? '').toLowerCase();
        if (!tag || !SAFE_SECONDARY_NUNJUCKS_TAGS.has(tag)) {
            throw new Error(
                `Secondary-provider template rendering for prompt '${promptName}' uses unsupported or dependent template tag '${tag || '{%'}' (e.g., AIPrompt/extends/import/from/dynamic include/custom extension) that cannot be isolated from global TemplateEngineServer.`,
            );
        }
    }
}

async function expandSecondaryTemplateIncludes(
    provider: IMetadataProvider,
    contextUser: UserInfo | undefined,
    rootText: string,
    rootId: string,
    promptName: string,
    visitedIds: Set<string>,
    depth: number,
    collectedPartialParams: SecondaryTemplateParamRow[],
    collectedPartialContentRows: ActiveTemplateContentRow[],
): Promise<string> {
    if (depth > MAX_SECONDARY_TEMPLATE_INCLUDE_DEPTH) {
        throw new Error(
            `Secondary-provider template rendering for prompt '${promptName}' exceeded maximum include depth (${MAX_SECONDARY_TEMPLATE_INCLUDE_DEPTH}).`,
        );
    }
    visitedIds.add(NormalizeUUID(rootId));

    const rawSpans = collectCommentAndRawSpans(rootText);
    const matches: Array<{ full: string; start: number; end: number; name: string }> = [];
    LITERAL_INCLUDE_OR_TEMPLATE_TAG_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = LITERAL_INCLUDE_OR_TEMPLATE_TAG_RE.exec(rootText)) !== null) {
        const start = m.index;
        const end = m.index + m[0].length;
        const insideRaw = rawSpans.some((span) => start >= span.start && end <= span.end);
        if (!insideRaw) {
            matches.push({ full: m[0], start, end, name: m[2] });
        }
    }

    let expanded = rootText;
    if (matches.length > 0) {
        const parts: string[] = [];
        let cursor = 0;
        for (const hit of matches) {
            parts.push(rootText.slice(cursor, hit.start));
            const dep = await LoadRawSecondaryProviderTemplateText(provider, contextUser, { Name: hit.name });
            if (!dep) {
                throw new Error(
                    `Secondary-provider template rendering for prompt '${promptName}' failed: active referenced template '${hit.name}' was not found on the secondary provider.`,
                );
            }
            if (visitedIds.has(NormalizeUUID(dep.TemplateID))) {
                throw new Error(
                    `Secondary-provider template rendering for prompt '${promptName}' detected a circular template reference involving '${hit.name}'.`,
                );
            }
            // Opus R15-L10 / Astra R15-M5: Carry included partials' active content rows and applicable
            // parameter defaults so CanRenderTemplate inspects partials and partial defaults resolve.
            collectedPartialContentRows.push(...dep.ContentRows);
            for (const p of dep.Params) {
                if (!p.TemplateContentID || UUIDsEqual(p.TemplateContentID, dep.ContentRecord.ID)) {
                    collectedPartialParams.push({ ...p, TemplateContentID: null });
                }
            }
            const childVisited = new Set(visitedIds);
            const resolvedDep = await expandSecondaryTemplateIncludes(
                provider,
                contextUser,
                dep.Text,
                dep.TemplateID,
                promptName,
                childVisited,
                depth + 1,
                collectedPartialParams,
                collectedPartialContentRows,
            );
            parts.push(resolvedDep);
            cursor = hit.end;
        }
        parts.push(rootText.slice(cursor));
        expanded = parts.join('');
    }

    assertOnlySafeSecondaryTemplateTags(expanded, promptName);
    return expanded;
}

/**
 * Loads an active template and expands all literal nested `{% include %}` / `{% template %}`
 * references strictly from `provider`, failing closed on missing/inactive rows, circular includes,
 * or dynamic template tags (Astra R12-H6/H7; Opus R12-H3).
 */
export async function LoadAndExpandSecondaryProviderTemplate(
    provider: IMetadataProvider,
    contextUser: UserInfo | undefined,
    templateId: string,
    promptName: string,
): Promise<ExpandedSecondaryProviderTemplate> {
    const loaded = await LoadRawSecondaryProviderTemplateText(provider, contextUser, { ID: templateId });
    if (!loaded) {
        throw new Error(
            `Secondary-provider template rendering for prompt '${promptName}' refused: active template or active content for TemplateID '${templateId}' was not found on the secondary provider.`,
        );
    }
    const partialParams: SecondaryTemplateParamRow[] = [];
    const partialContentRows: ActiveTemplateContentRow[] = [];
    const expandedText = await expandSecondaryTemplateIncludes(
        provider,
        contextUser,
        loaded.Text,
        loaded.TemplateID,
        promptName,
        new Set<string>(),
        0,
        partialParams,
        partialContentRows,
    );
    const rootParamNames = new Set(loaded.Params.map((p) => (p.Name ?? '').trim()).filter((n) => n.length > 0));
    const mergedParams: SecondaryTemplateParamRow[] = [
        ...loaded.Params,
        ...partialParams.filter((p) => {
            const name = (p.Name ?? '').trim();
            return name.length > 0 && !rootParamNames.has(name);
        }),
    ];
    return {
        TemplateID: loaded.TemplateID,
        TemplateName: loaded.TemplateName,
        ExpandedText: expandedText,
        TemplateRecord: loaded.TemplateRecord,
        ContentRecord: loaded.ContentRecord,
        ContentRows: [...loaded.ContentRows, ...partialContentRows],
        Params: mergedParams,
    };
}
