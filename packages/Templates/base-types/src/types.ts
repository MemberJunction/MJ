import type { IMetadataProvider, UserInfo } from '@memberjunction/core';

export interface TemplateRenderLimits {
    readonly MaxDepth: number;
    readonly MaxEmbeds: number;
    readonly MaxPromptCalls: number;
    readonly MaxOutputBytes: number;
    readonly TimeoutMs: number;
}

/**
 * Options of one template render (`RenderTemplate` / `RenderTemplateSimple`, and the prompt runner that asks for a
 * raw render on a prompt's behalf).
 */
export interface TemplateRenderOptions {
    /** Execution provider for permission checks and nested work. */
    Provider?: IMetadataProvider;
    /** Resolve an original-source document expression only when its branch renders. */
    ResolveDocumentSlot?: (index: number) => Promise<string>;
    /** Server callers can tighten the root limits. Nested calls share that budget. */
    Limits?: Partial<TemplateRenderLimits>;
    /**
     * Whether rendered output is HTML-entity escaped (default `true`). Pass `false` when the output is plain text for a
     * model or an email subject line, where `Acme & Co` must not become `Acme &amp; Co`.
     */
    autoescape?: boolean;
    /**
     * The user this render runs as. Template extensions such as `{% AIPrompt %}` and `{% template %}` act for this user.
     * Server callers should always pass it; omitting it leaves extensions with no user rather than falling back to
     * whoever last configured the process-wide engine.
     */
    ContextUser?: UserInfo;
}

/**
 * Simple result class for rendering a template
 */
export class TemplateRenderResult {
    /**
     * True if the template was rendered successfully, false otherwise
     */
    Success: boolean;
    /**
     * Output of the template rendering process
     */
    Output: string;
    /**
     * Optional, typically used only for Success=false
     */
    Message?: string;
}
