/**
 * @fileoverview Metadata-backed prompt resolution and Nunjucks rendering for realtime co-agent
 * framing, interactive-surface guidance, and desktop-control notes.
 *
 * Mirrors {@link ResolveNarrationInstructionsTemplate} in `realtime-narration.ts`: reads Active
 * `MJ: AI Prompts` rows synchronously from {@link AIEngine}'s cached prompts and renders Nunjucks
 * conditionals locally without hitting the database or throwing when metadata is absent (such as
 * DB-less unit tests or un-synced deployments), allowing callers to fall back deterministically.
 *
 * @module @memberjunction/ai-agents
 * @author MemberJunction.com
 */

import nunjucks from 'nunjucks';
import { HardenNunjucksRuntime } from '@memberjunction/nunjucks-sandbox';
import { AIEngine } from '@memberjunction/aiengine';
import type { RealtimeDisclosurePolicy } from './realtime-coagent-config';

/** Seeded `MJ: AI Prompts` name for the realtime co-agent identity, delegation, colleague, and tour framing. */
export const IDENTITY_FRAMING_PROMPT_NAME = 'Realtime Co-Agent - Identity Framing';

/** Seeded `MJ: AI Prompts` name for interactive-surface, ContextTool, app-control, and opt-in desktop-control framing. */
export const INTERACTIVE_SURFACE_FRAMING_PROMPT_NAME = 'Realtime Co-Agent - Interactive Surface Framing';

/** Seeded `MJ: AI Prompts` name for the desktop-control context note threaded to the Electron desktop client. */
export const DESKTOP_CONTROL_NOTE_PROMPT_NAME = 'Realtime Co-Agent - Desktop Control Note';

/** Seeded `MJ: AI Prompts` name for the desktop-control vision planner prompt. */
export const DESKTOP_CONTROL_VISION_PLANNER_PROMPT_NAME = 'Desktop Control - Vision Planner';

/** Seeded `MJ: AI Prompts` name for the multi-agent meeting-mode turn-taking framing. */
export const MEETING_FRAMING_PROMPT_NAME = 'Realtime Co-Agent - Meeting Mode Framing';

/** Seeded `MJ: AI Prompts` name for the conversation-artifact workspace framing. */
export const CONVERSATION_ARTIFACTS_FRAMING_PROMPT_NAME = 'Realtime Co-Agent - Conversation Artifacts Framing';

HardenNunjucksRuntime();

/** Shared non-escaping Nunjucks environment for rendering realtime prompt templates synchronously. */
const realtimeTemplateEnv = new nunjucks.Environment(null, {
    autoescape: false,
    throwOnUndefined: false,
});

/** Template variables for rendering {@link IDENTITY_FRAMING_PROMPT_NAME}. */
export interface IdentityFramingTemplateContext {
    /** Lead target agent display name. */
    TargetName: string;
    /** Stable delegation tool name (`invoke-target-agent`). */
    InvokeTargetAgentToolName: string;
    /** Whether direct actions are projected into the realtime tool set. */
    HasDirectTools: boolean;
    /** Optional colleague agents available for delegation. */
    Colleagues: ReadonlyArray<{
        Name: string;
        Description?: string;
        Disclosure: RealtimeDisclosurePolicy;
    }>;
    /** Optional pre-rendered interactive-surface clause appended at the end. */
    InteractiveSurfaceClause: string;
    /** Whether a scripted Guided Tour session is active at session start (suppresses unscripted ScreenShare tour prompt). */
    HasActiveTour?: boolean;
}

/** Template variables for rendering {@link INTERACTIVE_SURFACE_FRAMING_PROMPT_NAME}. */
export interface InteractiveSurfaceFramingTemplateContext {
    /** Stable delegation tool name (`invoke-target-agent`). */
    InvokeTargetAgentToolName: string;
    /** Whether non-ContextTool interactive surfaces (e.g. browser/whiteboard) are available. */
    HasOtherSurfaces: boolean;
    /** Whether `ContextTool` is present in the session's extra tools. */
    HasContextTool: boolean;
    /** Whether the host explicitly enabled opt-in OS desktop control (e.g. Electron Desktop app). */
    SupportsDesktopControl: boolean;
    /** When `true`, renders only the app-control (+ optional desktop-control) guidance snippet. */
    AppControlOnly?: boolean;
}

/**
 * Resolves the active `TemplateText` of a named `MJ: AI Prompts` record from {@link AIEngine}'s
 * in-memory cache (case/whitespace-insensitive name match, `Status === 'Active'`).
 *
 * Tolerant by contract: returns `null` (never throws) when the prompt is absent, inactive, empty,
 * or {@link AIEngine} has not been configured yet.
 *
 * @param promptName Exact (case-insensitive) name of the `MJ: AI Prompts` row.
 * @returns The non-empty template text, or `null`.
 */
export function ResolveRealtimePromptTemplate(promptName: string): string | null {
    try {
        const wanted = promptName.trim().toLowerCase();
        if (!wanted) {
            return null;
        }
        const prompt = (AIEngine.Instance.Prompts ?? []).find(
            (p) => p.Name?.trim().toLowerCase() === wanted && p.Status === 'Active'
        );
        const text = prompt?.TemplateText;
        return text && text.trim().length > 0 ? text : null;
    } catch {
        return null;
    }
}

/**
 * Resolves the DB-driven desktop-control session note (`Realtime Co-Agent - Desktop Control Note`)
 * from {@link AIEngine}'s cached prompts. Returns `null` when absent or unavailable.
 */
export function ResolveDesktopControlNoteTemplate(): string | null {
    return ResolveRealtimePromptTemplate(DESKTOP_CONTROL_NOTE_PROMPT_NAME);
}

/**
 * Renders a Nunjucks realtime template string with the supplied context.
 * Returns `null` (never throws) if rendering fails so callers can safely fall back.
 */
export function RenderRealtimeTemplate(templateText: string, context: Record<string, unknown>): string | null {
    try {
        HardenNunjucksRuntime();
        return realtimeTemplateEnv.renderString(templateText, context);
    } catch {
        return null;
    }
}

/**
 * Renders {@link IDENTITY_FRAMING_PROMPT_NAME} from metadata using Nunjucks when present in
 * {@link AIEngine}'s cache, or returns `null` when metadata is unavailable.
 */
export function RenderIdentityFramingFromMetadata(context: IdentityFramingTemplateContext): string | null {
    const templateText = ResolveRealtimePromptTemplate(IDENTITY_FRAMING_PROMPT_NAME);
    if (!templateText) {
        return null;
    }
    return RenderRealtimeTemplate(templateText, {
        targetName: context.TargetName,
        invokeTargetAgentToolName: context.InvokeTargetAgentToolName,
        hasDirectTools: context.HasDirectTools,
        colleagues: context.Colleagues.map((c) => ({
            name: c.Name,
            description: c.Description,
            disclosure: c.Disclosure,
        })),
        interactiveSurfaceClause: context.InteractiveSurfaceClause,
        hasActiveTour: context.HasActiveTour === true,
    });
}

/**
 * Renders {@link INTERACTIVE_SURFACE_FRAMING_PROMPT_NAME} from metadata using Nunjucks when
 * present in {@link AIEngine}'s cache, or returns `null` when metadata is unavailable.
 */
export function RenderInteractiveSurfaceFramingFromMetadata(
    context: InteractiveSurfaceFramingTemplateContext
): string | null {
    const templateText = ResolveRealtimePromptTemplate(INTERACTIVE_SURFACE_FRAMING_PROMPT_NAME);
    if (!templateText) {
        return null;
    }
    return RenderRealtimeTemplate(templateText, {
        invokeTargetAgentToolName: context.InvokeTargetAgentToolName,
        hasOtherSurfaces: context.HasOtherSurfaces,
        hasContextTool: context.HasContextTool,
        supportsDesktopControl: context.SupportsDesktopControl,
        appControlOnly: context.AppControlOnly === true,
    });
}

/**
 * Renders {@link MEETING_FRAMING_PROMPT_NAME} from metadata using Nunjucks when present in
 * {@link AIEngine}'s cache, or returns `null` when metadata is unavailable.
 */
export function RenderMeetingFramingFromMetadata(selfNames: readonly string[]): string | null {
    const templateText = ResolveRealtimePromptTemplate(MEETING_FRAMING_PROMPT_NAME);
    if (!templateText) {
        return null;
    }
    return RenderRealtimeTemplate(templateText, { selfNames });
}

/**
 * Renders {@link CONVERSATION_ARTIFACTS_FRAMING_PROMPT_NAME} from metadata using Nunjucks when
 * present in {@link AIEngine}'s cache, or returns `null` when metadata is unavailable.
 */
export function RenderConversationArtifactsFramingFromMetadata(artifactLines: string): string | null {
    const templateText = ResolveRealtimePromptTemplate(CONVERSATION_ARTIFACTS_FRAMING_PROMPT_NAME);
    if (!templateText) {
        return null;
    }
    return RenderRealtimeTemplate(templateText, { artifactLines });
}
