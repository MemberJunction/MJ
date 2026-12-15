/**
 * @fileoverview System placeholders for AI prompt templates.
 * 
 * This module provides a flexible system for defining placeholders that are automatically
 * available in all AI prompt templates. These placeholders can provide dynamic values
 * like current date/time, prompt metadata, user context, and more.
 * 
 * @module @memberjunction/ai-prompts
 * @author MemberJunction.com
 * @since 2.49.0
 */

import { ChatMessage } from '@memberjunction/ai';
import { AIPromptParams } from './prompt.types';
import {
    DatabasePlatform,
    DEFAULT_DATABASE_PLATFORM,
    DescribeSQLDialectForPrompt,
    DescribeSQLDialectName,
    Metadata,
    ResolvePlatformKey,
} from '@memberjunction/core';
import { format } from 'date-fns';
import { formatInTimeZone } from 'date-fns-tz';

/**
 * Resolves the database platform whose SQL this prompt execution should target.
 *
 * Order of preference:
 *   1. `params.provider` — the per-request metadata provider. On a multi-tenant
 *      server this is the ONLY correct source: the global provider may belong to
 *      a different tenant on a different platform.
 *   2. `Metadata.Provider` — the process-wide provider, for single-tenant hosts
 *      and CLI/worker contexts that never set a per-request provider.
 *   3. {@link DEFAULT_DATABASE_PLATFORM} — unchanged historical behaviour when
 *      nothing is configured (e.g. rendering a prompt in a unit test).
 *
 * Never throws: `Metadata.Provider` throws when there is no global object store,
 * and a prompt render must not fail because of that.
 */
function resolvePromptSQLPlatform(params: AIPromptParams): DatabasePlatform {
    if (params?.provider) {
        return ResolvePlatformKey(params.provider);
    }
    try {
        return ResolvePlatformKey(Metadata.Provider); // global-provider-ok: deliberate last resort — `params.provider` is preferred immediately above and is the only correct source on a multi-tenant server; this branch serves single-tenant hosts and CLI/worker renders that never set one, and throwing here would fail a prompt render rather than pick a dialect
    } catch {
        return DEFAULT_DATABASE_PLATFORM;
    }
}

/**
 * Defines a system placeholder that can be used in prompt templates.
 * 
 * @interface SystemPlaceholder
 * @property {string} name - The placeholder name (e.g., '_CURRENT_DATE')
 * @property {string} [description] - Optional description of what this placeholder provides
 * @property {string} [category] - Optional category for grouping placeholders in UI
 * @property {SystemPlaceholderRequirement[]} [requires] - What the value reads from the prompt parameters; `[]` means nothing (clock or environment), absent means it may read anything
 * @property {SystemPlaceholderFunction} getValue - Async function that returns the placeholder value
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface SystemPlaceholder {
    name: string;
    description?: string;
    category?: string;
    // case-violation-ok-legacy-back-compat: same case as this interface's other members, which every placeholder literal already writes
    requires?: ReadonlyArray<SystemPlaceholderRequirement>;
    getValue: SystemPlaceholderFunction;
}

/**
 * What a placeholder's value depends on:
 * - `prompt` — `params.prompt`
 * - `contextUser` — `params.contextUser`
 * - `execution` — the finished parameters of a running prompt (model override, configuration, conversation,
 *   validation). Only {@link SystemPlaceholderManager.ResolveAllPlaceholders} resolves these.
 */
export type SystemPlaceholderRequirement = 'prompt' | 'contextUser' | 'execution';

/** A bare token such as `{{ _CURRENT_DATE }}`, not one inside `{{{ }}}`. A filter, member read or tag is not one. */
const PLACEHOLDER_TOKEN = /(?<!\{)\{\{\s*([A-Za-z_]\w*)\s*\}\}(?!\})/g;

/**
 * Defines a category for organizing system placeholders in UI.
 * 
 * @interface SystemPlaceholderCategory
 * @property {string} name - The category name
 * @property {string} icon - Font Awesome icon class (without 'fa-' prefix)
 * @property {string} color - CSS color value for the category
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface SystemPlaceholderCategory {
    name: string;
    icon: string;
    color: string;
}

/**
 * Function type for system placeholder value resolution.
 * Receives the current prompt parameters and returns a string value.
 * 
 * @typedef {Function} SystemPlaceholderFunction
 * @param {AIPromptParams} params - The current prompt execution parameters
 * @returns {Promise<string>} The resolved placeholder value
 */
export type SystemPlaceholderFunction = (params: AIPromptParams) => Promise<string>;

/**
 * System placeholder categories for organizing placeholders in UI.
 */
export const SYSTEM_PLACEHOLDER_CATEGORIES: SystemPlaceholderCategory[] = [
    {
        name: 'Date & Time',
        icon: 'fa-calendar-days',
        color: '#17a2b8'
    },
    {
        name: 'Prompt Metadata',
        icon: 'fa-file-lines',
        color: '#6f42c1'
    },
    {
        name: 'User Context',
        icon: 'fa-user',
        color: '#28a745'
    },
    {
        name: 'Execution Context',
        icon: 'fa-microchip',
        color: '#fd7e14'
    },
    {
        name: 'Environment',
        icon: 'fa-server',
        color: '#dc3545'
    },
    {
        name: 'Data Platform',
        icon: 'fa-database',
        color: '#20c997'
    }
];

/**
 * Default system placeholders available in all prompt templates.
 * These cover common needs like date/time, prompt metadata, and user context.
 */
export const DEFAULT_SYSTEM_PLACEHOLDERS: SystemPlaceholder[] = [
    // Date/Time placeholders
    {
        name: '_CURRENT_DATE',
        description: 'Current date in YYYY-MM-DD format',
        category: 'Date & Time',
        requires: [],
        getValue: async (params: AIPromptParams) => {
            return format(new Date(), 'yyyy-MM-dd');
        }
    },
    {
        name: '_CURRENT_TIME',
        description: 'Current time in HH:MM AM/PM format with timezone',
        category: 'Date & Time',
        requires: [],
        getValue: async (params: AIPromptParams) => {
            const now = new Date();
            const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
            return formatInTimeZone(now, timeZone, 'h:mm a zzz');
        }
    },
    {
        name: '_CURRENT_DATE_AND_TIME',
        description: 'Full timestamp with date and time',
        category: 'Date & Time',
        requires: [],
        getValue: async (params: AIPromptParams) => {
            const now = new Date();
            const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
            return formatInTimeZone(now, timeZone, 'yyyy-MM-dd h:mm a zzz');
        }
    },
    {
        name: '_CURRENT_DAY_OF_WEEK',
        description: 'Current day name (e.g., Monday, Tuesday)',
        category: 'Date & Time',
        requires: [],
        getValue: async (params: AIPromptParams) => {
            return format(new Date(), 'EEEE');
        }
    },
    {
        name: '_CURRENT_TIMEZONE',
        description: 'Current timezone identifier',
        category: 'Date & Time',
        requires: [],
        getValue: async (params: AIPromptParams) => {
            return Intl.DateTimeFormat().resolvedOptions().timeZone;
        }
    },
    {
        name: '_CURRENT_TIMESTAMP_UTC',
        description: 'Current UTC timestamp in ISO format',
        category: 'Date & Time',
        requires: [],
        getValue: async (params: AIPromptParams) => {
            return new Date().toISOString();
        }
    },

    // Prompt metadata placeholders
    {
        name: '_OUTPUT_EXAMPLE',
        description: 'The expected output example from the prompt configuration',
        category: 'Prompt Metadata',
        requires: ['prompt'],
        getValue: async (params: AIPromptParams) => {
            return params.prompt.OutputExample || '';
        }
    },
    {
        name: '_PROMPT_NAME',
        description: 'The name of the current prompt',
        category: 'Prompt Metadata',
        requires: ['prompt'],
        getValue: async (params: AIPromptParams) => {
            return params.prompt.Name || '';
        }
    },
    {
        name: '_PROMPT_DESCRIPTION',
        description: 'The description of the current prompt',
        category: 'Prompt Metadata',
        requires: ['prompt'],
        getValue: async (params: AIPromptParams) => {
            return params.prompt.Description || '';
        }
    },
    {
        name: '_EXPECTED_OUTPUT_TYPE',
        description: 'The expected output type (string, object, number, etc.)',
        category: 'Prompt Metadata',
        requires: ['prompt'],
        getValue: async (params: AIPromptParams) => {
            return params.prompt.OutputType || 'string';
        }
    },
    {
        name: '_RESPONSE_FORMAT',
        description: 'The expected response format from the prompt',
        category: 'Prompt Metadata',
        requires: ['prompt'],
        getValue: async (params: AIPromptParams) => {
            return params.prompt.ResponseFormat || 'Any';
        }
    },

    // User context placeholders
    {
        name: '_USER_NAME',
        description: 'Current user\'s full name',
        category: 'User Context',
        requires: ['contextUser'],
        getValue: async (params: AIPromptParams) => {
            if (params.contextUser?.Name) {
                return params.contextUser.Name;
            }
            if (params.contextUser?.FirstName || params.contextUser?.LastName) {
                return `${params.contextUser.FirstName || ''} ${params.contextUser.LastName || ''}`.trim();
            }
            return 'Unknown User';
        }
    },
    {
        name: '_USER_EMAIL',
        description: 'Current user\'s email address',
        category: 'User Context',
        requires: ['contextUser'],
        getValue: async (params: AIPromptParams) => {
            return params.contextUser?.Email || '';
        }
    },
    {
        name: '_USER_ID',
        description: 'Current user\'s unique identifier',
        category: 'User Context',
        requires: ['contextUser'],
        getValue: async (params: AIPromptParams) => {
            return params.contextUser?.ID || '';
        }
    },

    // Environment placeholders
    {
        name: '_ENVIRONMENT',
        description: 'Current environment (development, staging, production)',
        category: 'Environment',
        requires: [],
        getValue: async (params: AIPromptParams) => {
            // This could be enhanced to read from process.env or configuration
            return process.env.NODE_ENV || 'development';
        }
    },
    {
        name: '_API_VERSION',
        description: 'Current API version',
        category: 'Environment',
        requires: [],
        getValue: async (params: AIPromptParams) => {
            // This could be enhanced to read from package.json or configuration
            return process.env.API_VERSION || '2.49.0';
        }
    },

    // Execution context placeholders
    {
        name: '_MODEL_ID',
        description: 'The AI model ID being used for this execution',
        category: 'Execution Context',
        requires: ['execution'],
        getValue: async (params: AIPromptParams) => {
            return params.override?.modelId || '';
        }
    },
    {
        name: '_VENDOR_ID',
        description: 'The AI vendor ID being used for this execution',
        category: 'Execution Context',
        requires: ['execution'],
        getValue: async (params: AIPromptParams) => {
            return params.override?.vendorId || '';
        }
    },
    {
        name: '_CONFIGURATION_ID',
        description: 'The configuration ID for environment-specific behavior',
        category: 'Execution Context',
        requires: ['execution'],
        getValue: async (params: AIPromptParams) => {
            return params.configurationId || '';
        }
    },
    {
        name: '_HAS_CONVERSATION_CONTEXT',
        description: 'Whether conversation messages are provided',
        category: 'Execution Context',
        requires: ['execution'],
        getValue: async (params: AIPromptParams) => {
            return (params.conversationMessages && params.conversationMessages.length > 0) ? 'true' : 'false';
        }
    },
    {
        name: '_CONVERSATION_LENGTH',
        description: 'Number of messages in the conversation context',
        category: 'Execution Context',
        requires: ['execution'],
        getValue: async (params: AIPromptParams) => {
            return String(params.conversationMessages?.length || 0);
        }
    },
    {
        name: '_TEMPLATE_MESSAGE_ROLE',
        description: 'How the template will be added to conversation (system, user, or none)',
        category: 'Execution Context',
        requires: ['execution'],
        getValue: async (params: AIPromptParams) => {
            return params.templateMessageRole || 'system';
        }
    },
    {
        name: '_IS_CHILD_PROMPT',
        description: 'Whether this prompt is being executed as a child of another prompt',
        category: 'Execution Context',
        requires: ['execution'],
        getValue: async (params: AIPromptParams) => {
            // We can infer this from whether childPrompts exist in the params
            return params.childPrompts ? 'false' : 'possibly';
        }
    },
    {
        name: '_VALIDATION_ENABLED',
        description: 'Whether output validation is enabled',
        category: 'Execution Context',
        requires: ['execution'],
        getValue: async (params: AIPromptParams) => {
            return params.skipValidation ? 'false' : 'true';
        }
    },

    // Data platform placeholders
    //
    // These exist so that a template which asks an LLM for SQL can be
    // parameterised by dialect WITHOUT being registered anywhere. Every prompt
    // render resolves every system placeholder, so "which templates get the
    // dialect?" is answered by a predicate — does the template reference the
    // placeholder? — rather than by a hardcoded list of TemplateIDs that a later
    // template inevitably fails to join.
    {
        name: '_SQL_DIALECT',
        description: "Platform key of the database this tenant's SQL runs on ('sqlserver', 'postgresql')",
        category: 'Data Platform',
        getValue: async (params: AIPromptParams) => {
            return resolvePromptSQLPlatform(params);
        }
    },
    {
        name: '_SQL_DIALECT_NAME',
        description: "Human-readable name of the tenant's database platform, e.g. 'PostgreSQL'",
        category: 'Data Platform',
        getValue: async (params: AIPromptParams) => {
            return DescribeSQLDialectName(resolvePromptSQLPlatform(params));
        }
    },
    {
        name: '_SQL_DIALECT_RULES',
        description: "Syntax briefing for the tenant's database platform — quoting, row limits, null-coalescing, date math. Drop into any prompt that asks for SQL.",
        category: 'Data Platform',
        getValue: async (params: AIPromptParams) => {
            return DescribeSQLDialectForPrompt(resolvePromptSQLPlatform(params));
        }
    }
];

/**
 * Manager class for system placeholders.
 * Provides methods to get, add, remove, and resolve placeholders.
 * 
 * @class SystemPlaceholderManager
 */
export class SystemPlaceholderManager {
    /**
     * Array of system placeholders. Protected to allow extension by subclasses.
     * @protected
     */
    protected static placeholders: SystemPlaceholder[] = [...DEFAULT_SYSTEM_PLACEHOLDERS];

    /**
     * Gets the current array of system placeholders.
     * Returns a reference to the array, allowing direct manipulation.
     * 
     * @returns {SystemPlaceholder[]} The array of system placeholders
     * 
     * @example
     * ```typescript
     * const placeholders = SystemPlaceholderManager.getPlaceholders();
     * placeholders.push({
     *   name: '_CUSTOM_VALUE',
     *   description: 'My custom value',
     *   getValue: async (params) => 'custom result'
     * });
     * ```
     */
    public static GetPlaceholders(): SystemPlaceholder[] {
        return this.placeholders;
    }

    /** @deprecated Use {@link GetPlaceholders}. */
    public static getPlaceholders(): SystemPlaceholder[] {
        return this.GetPlaceholders();
    }

    /**
     * Adds a new system placeholder.
     * 
     * @param {SystemPlaceholder} placeholder - The placeholder to add
     * @throws {Error} If a placeholder with the same name already exists
     * 
     * @example
     * ```typescript
     * SystemPlaceholderManager.addPlaceholder({
     *   name: '_ORGANIZATION_NAME',
     *   description: 'Current organization name',
     *   getValue: async (params) => {
     *     // Custom logic to get organization name
     *     return 'My Organization';
     *   }
     * });
     * ```
     */
    public static AddPlaceholder(placeholder: SystemPlaceholder): void {
        const existing = this.placeholders.find(p => p.name === placeholder.name);
        if (existing) {
            throw new Error(`System placeholder '${placeholder.name}' already exists`);
        }
        this.placeholders.push(placeholder);
    }

    /** @deprecated Use {@link AddPlaceholder}. */
    public static addPlaceholder(placeholder: SystemPlaceholder): void {
        return this.AddPlaceholder(placeholder);
    }

    /**
     * Removes a system placeholder by name.
     * 
     * @param {string} name - The name of the placeholder to remove
     * @returns {boolean} True if removed, false if not found
     */
    public static RemovePlaceholder(name: string): boolean {
        const index = this.placeholders.findIndex(p => p.name === name);
        if (index >= 0) {
            this.placeholders.splice(index, 1);
            return true;
        }
        return false;
    }

    /** @deprecated Use {@link RemovePlaceholder}. */
    public static removePlaceholder(name: string): boolean {
        return this.RemovePlaceholder(name);
    }

    /**
     * Resolves all system placeholders for the given prompt parameters.
     * Returns a map of placeholder names to their resolved values.
     * 
     * @param {AIPromptParams} params - The prompt parameters
     * @returns {Promise<Record<string, string>>} Map of placeholder names to values
     * 
     * @internal
     */
    public static async ResolveAllPlaceholders(params: AIPromptParams): Promise<Record<string, string>> {
        // Create promise array with placeholder name for mapping
        const resolvePromises = this.placeholders.map(async (placeholder) => {
            try {
                const value = await placeholder.getValue(params);
                return { name: placeholder.name, value };
            } catch (error) {
                console.error(`Error resolving system placeholder '${placeholder.name}':`, error);
                return { name: placeholder.name, value: '' }; // Default to empty string on error
            }
        });

        // Execute all promises in parallel
        const results = await Promise.all(resolvePromises);
        
        // Convert array of results to object
        const resolved: Record<string, string> = {};
        for (const result of results) {
            resolved[result.name] = result.value;
        }
        
        return resolved;
    }

    /**
     * Replaces bare `{{ _NAME }}` tokens in messages that never pass through the template engine, such as
     * scoped prompt parts. This is substitution, not rendering: filters, tags, `{{{ }}}` and every other
     * character stay as written. A token also stays as written when its placeholder declares no `requires`,
     * needs something `params` does not carry, needs `execution`, fails, or returns no value, so the model
     * sees the token rather than an empty value. Only string content is read. Each placeholder resolves
     * once per call, so every message sees the same clock.
     *
     * @param messages - The messages to resolve. Not modified.
     * @param params - What is known before the prompt runs, typically `contextUser`
     * @returns The messages with resolved tokens replaced, in the same order
     */
    public static async ReplaceAvailablePlaceholders(messages: ChatMessage[], params: Partial<AIPromptParams>): Promise<ChatMessage[]> {
        const names = new Set<string>();
        for (const m of messages) {
            if (typeof m.content !== 'string') continue;
            for (const [, name] of m.content.matchAll(PLACEHOLDER_TOKEN)) names.add(name);
        }
        if (names.size === 0) return messages;
        const values = await this.resolveAvailable(names, params);
        if (values.size === 0) return messages;
        return messages.map(m => typeof m.content === 'string'
            ? { ...m, content: m.content.replace(PLACEHOLDER_TOKEN, (token, name: string) => values.get(name) ?? token) }
            : m);
    }

    /**
     * Values for every placeholder whose `requires` the params meet: the clock and environment values, and
     * with `contextUser` the user values. Placeholders that need the prompt or the execution, fail, or
     * return no value are left out. For templates rendered outside a prompt run, such as skill instructions.
     *
     * @param params - What is known outside a prompt run, typically `contextUser`
     * @returns Placeholder names mapped to their values
     */
    public static async ResolveAvailablePlaceholders(params: Partial<AIPromptParams>): Promise<Record<string, string>> {
        const names = new Set(this.placeholders.map(p => p.name));
        return Object.fromEntries(await this.resolveAvailable(names, params));
    }

    /** Values for those of `names` whose `requires` the params meet; failed and empty ones are left out. */
    private static async resolveAvailable(names: ReadonlySet<string>, params: Partial<AIPromptParams>): Promise<Map<string, string>> {
        const has: Record<SystemPlaceholderRequirement, boolean> = {
            prompt: params.prompt != null,
            contextUser: params.contextUser != null,
            execution: false,
        };
        const available = this.placeholders.filter(p => names.has(p.name) && p.requires?.every(r => has[r]));
        const values = await Promise.all(available.map(async (placeholder) => {
            try {
                return await placeholder.getValue(params as AIPromptParams);
            } catch (error) {
                console.error(`Error resolving system placeholder '${placeholder.name}':`, error);
                return null;
            }
        }));
        const resolved = new Map<string, string>();
        available.forEach((placeholder, i) => {
            if (values[i] != null) resolved.set(placeholder.name, String(values[i]));
        });
        return resolved;
    }

    /** @deprecated Use {@link ResolveAllPlaceholders}. */
    public static async resolveAllPlaceholders(params: AIPromptParams): Promise<Record<string, string>> {
        return this.ResolveAllPlaceholders(params);
    }

    /**
     * Gets a specific placeholder by name.
     * 
     * @param {string} name - The placeholder name
     * @returns {SystemPlaceholder | undefined} The placeholder if found
     */
    public static GetPlaceholder(name: string): SystemPlaceholder | undefined {
        return this.placeholders.find(p => p.name === name);
    }

    /** @deprecated Use {@link GetPlaceholder}. */
    public static getPlaceholder(name: string): SystemPlaceholder | undefined {
        return this.GetPlaceholder(name);
    }

    /**
     * Clears all custom placeholders and resets to defaults.
     * Useful for testing or resetting state.
     */
    public static ResetToDefaults(): void {
        this.placeholders = [...DEFAULT_SYSTEM_PLACEHOLDERS];
    }

    /** @deprecated Use {@link ResetToDefaults}. */
    public static resetToDefaults(): void {
        return this.ResetToDefaults();
    }
}