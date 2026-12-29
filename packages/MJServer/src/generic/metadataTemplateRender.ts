/**
 * @fileoverview Shared helper for rendering seeded `MJ: Templates` metadata records inside
 * `@memberjunction/server` with fail-open fallback behavior when templates are absent or
 * un-synced (e.g. unit tests or fresh databases).
 *
 * @module @memberjunction/server
 */

import type { UserInfo } from '@memberjunction/core';
import type { MJTemplateContentEntity, MJTemplateEntityExtended } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { TemplateEngineServer } from '@memberjunction/templates';

function selectActiveContent(
    template: MJTemplateEntityExtended,
    contentTypeName?: string,
): MJTemplateContentEntity | undefined {
    if (contentTypeName) {
        const wanted = contentTypeName.trim().toLowerCase();
        const typeRow = TemplateEngineServer.Instance.TemplateContentTypes.find(
            (t) => t.Name?.trim().toLowerCase() === wanted,
        );
        const matches = template.Content.filter((c) => {
            if (c.IsActive === false || !c.TemplateText || c.TemplateText.trim().length === 0) {
                return false;
            }
            if (c.Type && c.Type.trim().toLowerCase() === wanted) {
                return true;
            }
            return typeRow ? UUIDsEqual(c.TypeID, typeRow.ID) : false;
        });
        if (matches.length > 0) {
            return [...matches].sort((a, b) => a.Priority - b.Priority)[0];
        }
        return undefined;
    }
    const highest = template.GetHighestPriorityContent();
    if (highest && highest.IsActive !== false && highest.TemplateText && highest.TemplateText.trim().length > 0) {
        return highest;
    }
    return undefined;
}

/**
 * Renders an active `MJ: Templates` record from {@link TemplateEngineServer}'s in-memory cache.
 *
 * Callers rendering HTML with untrusted inputs MUST keep `autoescape: true` (the default) and
 * pass untrusted values raw so Nunjucks escapes them once. Returns `null` (never throws) when
 * the template or requested content type is missing, inactive, empty, or fails to render.
 */
export async function RenderServerMetadataTemplate(
    templateName: string,
    data: Record<string, unknown>,
    options?: {
        contentTypeName?: 'HTML' | 'Text';
        autoescape?: boolean;
        contextUser?: UserInfo;
    },
): Promise<string | null> {
    try {
        const engine = TemplateEngineServer.Instance;
        const template = engine.FindTemplate(templateName);
        if (!template || template.IsActive === false) {
            return null;
        }
        const content = selectActiveContent(template, options?.contentTypeName);
        if (!content) {
            return null;
        }
        const result = await engine.RenderTemplate(
            template,
            content,
            data,
            true,
            true,
            {
                autoescape: options?.autoescape ?? true,
                ContextUser: options?.contextUser,
            },
        );
        return result.Success && result.Output !== null && result.Output !== undefined
            ? result.Output
            : null;
    } catch {
        return null;
    }
}
