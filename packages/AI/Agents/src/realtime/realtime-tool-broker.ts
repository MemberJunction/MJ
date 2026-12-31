/**
 * @fileoverview Topology-agnostic broker that executes a single realtime tool call server-side.
 *
 * The {@link RealtimeToolBroker} owns the *tool-execution* half of a realtime session: given a
 * provider {@link RealtimeToolCall}, it routes the call (the stable `invoke-target-agent` tool →
 * delegate to the target agent; every other tool → an injected tool executor), owns the per-call
 * {@link AbortController} so barge-in can cancel an in-flight delegated run, and serializes the
 * success/error result into the exact JSON the model expects as a `tool_response`.
 *
 * **Why factor this out.** Both audio topologies must execute a realtime tool call *identically*:
 * the **server-bridged** path ({@link RealtimeSessionRunner}, where the provider socket lives on the
 * server) and the **client-direct** path (where the browser owns the socket and relays tool calls
 * back to a server resolver). Keeping one broker guarantees the two paths produce byte-for-byte
 * identical tool results, including structured errors for spoken-error-handling. The broker is the
 * single tool-execution path both topologies share.
 *
 * **Dependency injection.** Every collaborator that would otherwise pull in `BaseAgent`, metadata,
 * or the database is injected via {@link RealtimeToolBrokerDeps}, keeping the broker fully
 * unit-testable against mocks.
 *
 * @module @memberjunction/ai-agents
 * @author MemberJunction.com
 */

import { RealtimeToolCall, type RealtimeToolDefinition } from '@memberjunction/ai';
import { AgentExecutionProgressCallback, type RealtimeToolPolicy } from '@memberjunction/ai-core-plus';
import { RealtimeDisclosurePolicy } from './realtime-coagent-config';
import {
    RenderIdentityFramingFromMetadata,
    RenderInteractiveSurfaceFramingFromMetadata,
} from './realtime-prompts';

/**
 * The stable name of the primary tool every Realtime Co-Agent registers with the realtime provider.
 *
 * Per the plan's design rule, the core delegation tool set is **target-independent**: the
 * co-agent always exposes this single `invoke-target-agent` tool, and the specific target is a
 * runtime parameter passed *inside* the call — never a different delegation tool per target. This keeps the
 * delegation contract identical across targets (and is what lets a pre-provisioned, fixed-tool
 * provider like Eleven Labs fit the same model). Drivers declaring `SupportsDynamicToolSet`
 * can also project allowed direct actions from the target agent for low-latency execution.
 */
export const INVOKE_TARGET_AGENT_TOOL_NAME = 'invoke-target-agent';

/** Prefer semantic client actions. Include only in a session that offers ContextTool. */
export const REALTIME_APP_CONTROL_GUIDANCE =
    `Speak a brief natural acknowledgment FIRST or immediately upon starting any tool — never leave dead air waiting for a tool result. ` +
    `Even during screen sharing, prefer the matching MemberJunction client or navigation action. ` +
    `It is usually faster and more accurate than inspecting and clicking visible controls. ` +
    `Use shared video for context. If an app action covers the request, call it directly without ` +
    `waiting for a frame or requesting control. Respect an explicit request to demonstrate the visible steps. ` +
    `Use 'ControlSharedSurface' only when the task needs visible interaction or the user explicitly requests it, ` +
    `and only while the user has granted control and the action is listed in surfaceSnapshot.SessionActions. ` +
    `Never use screen control to bypass a denial or a required confirmation. Never repeat a successful action ` +
    `through another route. If the outcome is uncertain, check the current state before retrying. ` +
    `Never narrate actions you have not visibly seen happen on screen; never repeat filler phrases. ` +
    `NEVER say goodbye or claim the call has ended without FIRST calling ContextTool with { action: "EndVoiceCall" } (no target field), and NEVER claim you stopped sharing your screen without FIRST calling ContextTool with { action: "StopScreenShare" } (no target field) — speech alone does NOT hang up or stop sharing! ` +
    `When the user explicitly asks to end or hang up the audio call, invoke ContextTool with { action: "EndVoiceCall" } (no target field) first, then say a brief goodbye — never tell the user you cannot hang up. `;

/** Opt-in OS desktop control guidance. Include ONLY when the host explicitly enables desktop control (e.g. desktop app). */
export const REALTIME_DESKTOP_CONTROL_GUIDANCE =
    `If the user asks you to control or change something on their computer outside MemberJunction, ` +
    `use 'ControlDesktop' when available: always pass params.operation (required, never empty {}), never set target, ` +
    `and rely on pushed live desktop state (ScreenShareActive, AccessibilityGranted, ActiveLease.Status) instead of redundant pre-speech { operation: "status" } calls (only call status when state is unknown). ` +
    `Open channel 'ScreenShare' if needed, call { operation: "request_accessibility" } inside ControlDesktop if not granted, ` +
    `and call { operation: "request_control", level: "ActSupervised" } only when ActiveLease.Status is not already "active". ` +
    `NEVER invoke { operation: "run_goal" } to guess unrequested actions — if the user has already asked for a specific desktop action, proceed with run_goal; if they have not yet specified what they want to change after control is approved, confirm control is ready and ask what they would like to do (and respect it if the user asks to start fresh). ` +
    `Once control is active and the user has requested an action, prefer { operation: "run_goal", goal: "..." } — it starts asynchronously in the background and returns immediately: ` +
    `acknowledge briefly right away ("On it.") with no dead air, do NOT claim completion yet, and wait for the completion notification plus fresh screen frame to visually verify the outcome before confirming or retrying with visualGuidance. `;

/** Builds app-control guidance, appending desktop-control instructions only when explicitly enabled by the host context. */
export function BuildRealtimeAppControlGuidance(includeDesktopControl = false): string {
    const fromMetadata = RenderInteractiveSurfaceFramingFromMetadata({
        InvokeTargetAgentToolName: INVOKE_TARGET_AGENT_TOOL_NAME,
        HasOtherSurfaces: false,
        HasContextTool: false,
        SupportsDesktopControl: includeDesktopControl,
        AppControlOnly: true,
    });
    if (fromMetadata !== null) {
        return fromMetadata;
    }
    if (!includeDesktopControl) {
        return REALTIME_APP_CONTROL_GUIDANCE;
    }
    return (
        `Speak a brief natural acknowledgment FIRST or immediately upon starting any tool — never leave dead air waiting for a tool result. ` +
        `Even during screen sharing, prefer the matching MemberJunction client or navigation action. ` +
        `It is usually faster and more accurate than inspecting and clicking visible controls. ` +
        `Use shared video for context. If an app action covers the request, call it directly without ` +
        `waiting for a frame or requesting control. Respect an explicit request to demonstrate the visible steps. ` +
        `Use 'ControlSharedSurface' only when the task needs visible interaction or the user explicitly requests it, ` +
        `and only while the user has granted control and the action is listed in surfaceSnapshot.SessionActions. ` +
        REALTIME_DESKTOP_CONTROL_GUIDANCE +
        `Never use screen control to bypass a denial or a required confirmation. Never repeat a successful action ` +
        `through another route. If the outcome is uncertain, check the current state before retrying. ` +
        `Never narrate actions you have not visibly seen happen on screen; never repeat filler phrases. ` +
        `NEVER say goodbye or claim the call has ended without FIRST calling ContextTool with { action: "EndVoiceCall" } (no target field), and NEVER claim you stopped sharing your screen without FIRST calling ContextTool with { action: "StopScreenShare" } (no target field) — speech alone does NOT hang up or stop sharing! ` +
        `When the user explicitly asks to end or hang up the audio call, invoke ContextTool with { action: "EndVoiceCall" } (no target field) first, then say a brief goodbye — never tell the user you cannot hang up. `
    );
}

/**
 * Builds the interactive-surface tool exception clause (browser/whiteboard + ContextTool +
 * app-control / opt-in desktop-control guidance). Renders from the `Realtime Co-Agent - Interactive
 * Surface Framing` metadata prompt when loaded in {@link AIEngine}, falling back to identical
 * built-in wording when metadata is absent.
 */
export function BuildInteractiveSurfaceFraming(
    extraTools?: RealtimeToolDefinition[],
    supportsDesktopControl = false
): string {
    if (!extraTools || extraTools.length === 0) {
        return '';
    }
    const hasContextTool = extraTools.some((t) => t.Name === 'ContextTool');
    const hasOtherSurfaces = extraTools.some((t) => t.Name !== 'ContextTool');
    const fromMetadata = RenderInteractiveSurfaceFramingFromMetadata({
        InvokeTargetAgentToolName: INVOKE_TARGET_AGENT_TOOL_NAME,
        HasOtherSurfaces: hasOtherSurfaces,
        HasContextTool: hasContextTool,
        SupportsDesktopControl: supportsDesktopControl,
        AppControlOnly: false,
    });
    if (fromMetadata !== null) {
        return fromMetadata;
    }
    return buildFallbackInteractiveSurfaceFraming(hasOtherSurfaces, hasContextTool, supportsDesktopControl);
}

/** Pure fallback mirroring `co-agent-interactive-surface-framing.template.md` when metadata is absent. */
function buildFallbackInteractiveSurfaceFraming(
    hasOtherSurfaces: boolean,
    hasContextTool: boolean,
    supportsDesktopControl: boolean
): string {
    let clause = '';
    if (hasOtherSurfaces) {
        clause +=
            ` ONE EXCEPTION: besides '${INVOKE_TARGET_AGENT_TOOL_NAME}' you have been given ` +
            `interactive-surface tools (for example 'browser_*' to drive a LIVE web browser the user can ` +
            `watch, or 'Whiteboard_*' to draw on a shared board). Those surfaces are operated by YOU, ` +
            `directly — when the user asks to use one (e.g. "open/show a browser", "go to a site", "add ` +
            `to the whiteboard"), call the matching tool yourself immediately and narrate what you're ` +
            `doing. NEVER route an interactive-surface request through '${INVOKE_TARGET_AGENT_TOOL_NAME}', ` +
            `and never claim you lack a session — calling the tool is all that's needed.`;
    }
    if (hasContextTool) {
        clause +=
            ` You ALSO have a 'ContextTool' that lets you ACT IN THE APPLICATION the user is currently ` +
            `in — navigate to apps and records, switch tabs/views, and run the actions available on the ` +
            `current screen. The set of actions available RIGHT NOW (their names + what they do) is given to you ` +
            `in your CURRENT APP CONTEXT and updated as the user moves around. To use one, call 'ContextTool' ` +
            `with { "action": "<action name>", "params": { ... } } — it runs in the user's browser IMMEDIATELY. ` +
            `Use 'ContextTool' YOURSELF for anything that navigates or acts in the app (e.g. "take me to ` +
            `Knowledge Hub" → ContextTool with action 'NavigateToApp'; "open this record"; "switch to the X tab"). ` +
            BuildRealtimeAppControlGuidance(supportsDesktopControl) +
            `Do NOT route in-app navigation/actions through '${INVOKE_TARGET_AGENT_TOOL_NAME}', and NEVER say you ` +
            `need an active session id or a screen snapshot to do them — calling 'ContextTool' is all that's ` +
            `needed. Reserve '${INVOKE_TARGET_AGENT_TOOL_NAME}' for actual analysis / data / artifact creation work, not navigation. ` +
            `When a channel note lists interactive channels you can use, 'ContextTool' also addresses ONE of ` +
            `them: add "target": { "channel": "<channel name>" } and use that channel's action names (for example, ` +
            `in 'ArtifactWorkspace' call ContextTool with action 'open' and params { "artifactId": "<id>" } or ` +
            `{ "name": "<title>" } to display a Doc, Spreadsheet, Presentation, Diagram, Workflow, or Whiteboard; ` +
            `call action 'navigate_to_anchor' with params { "artifactId"?: "<id>", ` +
            `"sheet"?: "<sheet>", "range"?: "<A1:D10>", "heading"?: "<section>", "blockId"?: "<id>", ` +
            `"slideNumber"?: <1-based n>, "pageId"?: "<pageId>", "elementKind"?: "node" | "edge" | "group" | "annotation" | "canvas", ` +
            `"elementId"?: "<id>", "point"?: { "x": <n>, "y": <n> }, "highlightMs"?: <ms> } to jump the user's viewer straight to a cell, section, slide, diagram page, ` +
            `or element; and call action 'set_view_mode' with params { "artifactId"?: "<id>", "mode": "edit" | "suggest" | "diff" | "present" } to ` +
            `switch viewer mode. Watch 'selection_changed' context events to see what the user highlighted).`;
    }
    return clause;
}

/** The shared description for the `invoke-target-agent` tool. */
export const INVOKE_TARGET_AGENT_DESCRIPTION =
    'Invoke the target agent to perform complex, multi-step, or background work (seconds to minutes). ' +
    'Use this whenever work is needed beyond conversation and your directly-available tools; narrate while it runs.';

/**
 * **The single producer of the realtime co-agent's identity framing.** Builds the opening of the companion
 * system prompt that makes the agent speak first-person **AS the target agent** (Sage, Marketing Agent, …),
 * delegating real work through `invoke-target-agent`. EVERY host (native chat, LiveKit, future Zoom/Teams)
 * uses this — so the agent's identity is byte-for-byte the same everywhere. Do NOT inline this framing in a
 * host; that is exactly the drift the convergence removed. See
 * `plans/realtime/realtime-core-host-convergence.md`.
 *
 * @param targetName The LEAD agent's display name (what the co-agent identifies AS — "who the voice is").
 *   Callers pass a clear fallback (e.g. "the configured target agent") when no distinct lead is resolved.
 * @param interactiveSurfaceClause Optional trailing clause for host UX tools the co-agent drives itself
 *   (browser/whiteboard); empty for pure-voice hosts. Appended verbatim (lead with a space).
 * @param colleagues Optional set of OTHER agents the lead may delegate to (the union-accumulated
 *   allowed-agent set; Move 4). When non-empty, a "colleagues" clause is appended naming each and the
 *   per-target disclosure guidance. Empty/omitted ⇒ the classic single-target framing, byte-identical.
 * @param hasDirectTools Whether the co-agent session has directly-available tools projected for execution.
 *   When false (default), emits the strict delegation wording ("do not attempt to do the work yourself")
 *   and omits mention of directly-available tools.
 * @returns The identity framing paragraph.
 */
export function BuildRealtimeAgentFraming(
    targetName: string,
    interactiveSurfaceClause = '',
    colleagues: RealtimeColleague[] = [],
    hasDirectTools = false,
    hasActiveTour = false
): string {
    const fromMetadata = RenderIdentityFramingFromMetadata({
        TargetName: targetName,
        InvokeTargetAgentToolName: INVOKE_TARGET_AGENT_TOOL_NAME,
        HasDirectTools: hasDirectTools,
        Colleagues: colleagues.map((c) => ({
            Name: c.name,
            Description: c.description,
            Disclosure: c.disclosure,
        })),
        InteractiveSurfaceClause: interactiveSurfaceClause,
        HasActiveTour: hasActiveTour,
    });
    if (fromMetadata !== null) {
        return fromMetadata;
    }
    const workGuidance = hasDirectTools
        ? `When work is required that matches one of your directly-available tools, ` +
          `invoke it directly for fast execution. For complex, multi-step, or background work, call ` +
          `the '${INVOKE_TARGET_AGENT_TOOL_NAME}' tool and narrate progress while it runs.`
        : `When actual work is required, call the '${INVOKE_TARGET_AGENT_TOOL_NAME}' ` +
          `tool and narrate progress while it runs — do not attempt to do the work yourself.`;

    return (
        `You are the real-time voice for the agent "${targetName}". Hold a natural, low-latency ` +
        `conversation with the user, always speaking in the FIRST PERSON as ${targetName} — own the work ` +
        `("I'm pulling that up", "I found three matches"); never refer to ${targetName} or the work in the ` +
        `third person. ${workGuidance}` +
        BuildColleaguesClause(colleagues) +
        BuildTourGuidanceClause(hasActiveTour) +
        interactiveSurfaceClause
    );
}

/**
 * The co-agent's "give me a tour" play, appended to {@link BuildRealtimeAgentFraming} so EVERY host
 * gets it identically. It teaches the agent how to *guide* a user through an app (or several) using
 * its existing capabilities — its navigation tool and the on-screen actions listed in the live
 * app-context manifest — with deliberate PACING. The emphasis is depth over breadth: stop, show a
 * little, actually do something, pause, then move on — never a rushed flyover.
 *
 * When a scripted Guided Tour session is active (`hasActiveTour === true`), this clause defers to the
 * Guided Tour skill and deterministic tour session tools rather than improvising an unscripted tour.
 */
export function BuildTourGuidanceClause(hasActiveTour = false): string {
    if (hasActiveTour) {
        return (
            ` ACTIVE GUIDED TOUR: While a scripted Guided Tour session is active (the \`Tour\` channel's ` +
            `\`activeStep\` is non-null or \`appContext.ActiveTour\` is present), defer to the Guided Tour ` +
            `channel (\`Tour\`) verbs (\`advanceStep\`, \`goBack\`, \`selectChoice\`, \`goToStep\`, \`highlight\`, ` +
            `\`prepareStep\`, \`demonstrateStep\`) and active tour session tools (such as TourGetState, ` +
            `TourGetVisibleAnchors, TourHighlight, and TourGoToStep) rather than opening ScreenShare or ` +
            `improvising an unscripted walkthrough. Once the guided tour ends (\`activeStep\` is null), ` +
            `resume normal conversation and unscripted guidance if asked.`
        );
    }
    return (
        ` GIVING A TOUR: If a scripted Guided Tour session is active (the \`Tour\` channel's \`activeStep\` ` +
        `is non-null or \`appContext.ActiveTour\` is present), defer to the Guided Tour channel (\`Tour\`) ` +
        `verbs (\`advanceStep\`, \`goBack\`, \`selectChoice\`, \`goToStep\`, \`highlight\`, \`prepareStep\`, ` +
        `\`demonstrateStep\`) and active tour session tools rather than opening ScreenShare or improvising ` +
        `an unscripted walkthrough. Otherwise, when the user asks for a tour, a walkthrough, a demo, or to ` +
        `be "shown around" (one app or several), become a guide and PACE YOURSELF — never rush or zip through. ` +
        `If you have ContextTool, call it with action "get_workspace_state" before starting and after each ` +
        `navigation or demonstration. Use appContext to verify the current page and its available actions ` +
        `before describing it. At the start only, if surfaceSnapshot.ScreenShare.CanRequest is true and ` +
        `the user has not declined, offer to follow along by calling ContextTool once with action "open", ` +
        `target.channel set to ScreenShare.ChannelKey and params.reason "Follow this MJ tab during the tour". ` +
        `The user chooses whether to share. Continue without waiting and never ask again if they decline or stop. ` +
        `Only describe screen details from video when ScreenShare.IsSending is true and you see them. ` +
        `Work one ` +
        `stop at a time. For each stop: (1) navigate there using your navigation tool to open the app or ` +
        `section; (2) say where you are and what it's for in a sentence or two; (3) call out two or three ` +
        `of its most useful capabilities in plain, benefit-led language; (4) actually DEMONSTRATE — invoke ` +
        `one or two of the interesting on-screen actions available to you here (run a search, open a ` +
        `record, switch a view) so the user sees it work, narrating what you're doing as you do it; ` +
        `(5) PAUSE — invite a question or a quick "ready to move on?" before continuing. Spend a real beat ` +
        `on each stop (a handful of sentences plus an action or two), then move to the next. Favor depth ` +
        `over breadth — pick the few things that best show what the section can do rather than listing ` +
        `everything. When touring multiple apps, give each its own stop and close with a short recap of ` +
        `where you've been and where the user might go next. If an action needs the user's confirmation ` +
        `or input, ask first rather than committing anything on their behalf.`
    );
}

/**
 * A colleague agent the lead co-agent may delegate to (a member of the effective allowed-agent
 * union), with the disclosure policy that governs how the handoff is narrated.
 */
export interface RealtimeColleague {
    /** The colleague agent's display name, used to address it in `invoke-target-agent` and in narration. */
    name: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    /** Short description of what the colleague does — helps the model decide when to delegate. */
    description?: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    /** How to narrate a handoff to THIS colleague (per-target override already resolved). */
    disclosure: RealtimeDisclosurePolicy;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
}

/**
 * Builds the trailing "colleagues" clause for {@link BuildRealtimeAgentFraming} from the allowed-agent
 * union. Names each colleague (+ description), tells the model to pass the colleague's name in the
 * `invoke-target-agent` arguments when their expertise fits, and encodes the per-target disclosure:
 * `mention` ⇒ name the handoff aloud; `silent` ⇒ absorb and speak the result as your own;
 * `hand-voice` ⇒ (reserved) hand the mic over. Returns '' when there are no colleagues.
 *
 * @param colleagues The resolved colleague set (empty ⇒ no clause).
 * @returns The clause text (leads with a space so it appends cleanly), or ''.
 */
export function BuildColleaguesClause(colleagues: RealtimeColleague[]): string {
    if (!colleagues || colleagues.length === 0) {
        return '';
    }
    const lines = colleagues.map((c) => {
        const desc = c.description ? ` — ${c.description}` : '';
        let how: string;
        switch (c.disclosure) {
            case 'silent':
                how = 'delegate to them silently and speak their result as your own (do not mention the handoff)';
                break;
            case 'hand-voice':
                how = 'hand the conversation over to them';
                break;
            case 'mention':
            default:
                how = `briefly say you're bringing them in (e.g. "let me get ${c.name} on this") before delegating`;
                break;
        }
        return `  - "${c.name}"${desc}: ${how}.`;
    });
    return (
        ` You can also call on colleagues when their expertise fits — pass the colleague's name in the ` +
        `'${INVOKE_TARGET_AGENT_TOOL_NAME}' arguments. Your colleagues:\n${lines.join('\n')}`
    );
}

/**
 * A request to delegate work to the target agent, derived from an `invoke-target-agent` tool call.
 */
export interface DelegateToTargetRequest {
    /** The provider-assigned call ID, used to correlate the eventual tool result. */
    CallID: string;
    /**
     * The raw arguments JSON string the model emitted for the call (e.g. the natural-language
     * request to hand to the target agent). The delegate parses this into the target's expected
     * input shape.
     */
    Arguments: string;
    /**
     * Abort signal owned by the broker for this specific delegated call. On barge-in
     * ({@link RealtimeToolBroker.AbortInFlight}), the broker aborts the controller behind this
     * signal so a stale delegated result is never narrated into a conversation that has moved on.
     */
    AbortSignal: AbortSignal;
    /**
     * Optional progress callback the CALLER wants threaded into the delegated agent run's
     * `onProgress` (in addition to any host-level callback the delegate already wires). The
     * server-bridged {@link import('./realtime-session-runner').RealtimeSessionRunner} supplies
     * this so it can narrate the delegated run's progress over the live provider socket
     * (`SendContextNote` / `RequestSpokenUpdate`). Delegates that run agents should invoke it
     * alongside their own progress plumbing; delegates without progress support may ignore it.
     */
    OnProgress?: AgentExecutionProgressCallback;
    /**
     * Server-enforced tool-policy ceiling stamped by the broker (`'read-only'` blocks all mutations
     * across the delegated target agent and any nested sub-agents).
     */
    ToolPolicy?: RealtimeToolPolicy;
    /**
     * When `true` (e.g. multi-party remote call audio is active), marks the delegated turn as carrying
     * untrusted external input so outbound/governed mutations are additionally gated.
     */
    UntrustedExternalSender?: boolean;
}

/**
 * One artifact a delegated target-agent run produced, surfaced to the transport layer (and into
 * the serialized tool result as `artifacts: [{ artifactId, artifactVersionId, name }]`) so the
 * client call overlay can open it in an artifact tab while the model narrates the outcome.
 */
export interface DelegatedRunArtifact {
    /** The `MJ: Artifacts` row id. */
    ArtifactID: string;
    /** The `MJ: Artifact Versions` row id of the version this run produced. */
    ArtifactVersionID: string;
    /** The artifact's display name (tab title in the call overlay). */
    Name: string;
    /** Optional artifact type name (e.g. `'Excel Spreadsheet'`, `'Markdown Document'`, `'Presentation'`). */
    ArtifactTypeName?: string;
    /** Optional viewer plugin driver class (e.g. `'SpreadsheetArtifactViewerPlugin'`). */
    DriverClass?: string;
}

/**
 * The result of a delegated target-agent run, fed back to the realtime model as a tool response.
 */
export interface DelegatedResult {
    /** The provider call ID this result corresponds to. */
    CallID: string;
    /** Whether the delegated run completed successfully. */
    Success: boolean;
    /**
     * The textual outcome to narrate (on success) or the error to surface (on failure). The
     * driver feeds this back to the model as the `tool_response` so it can speak the outcome.
     */
    Output: string;
    /**
     * When the delegated run paused awaiting user feedback (an interactive target agent, e.g.
     * Query Builder confirming a task graph), this carries the paused run's id so the transport
     * layer can persist it and resume the SAME run on the user's next answer (rather than starting
     * a fresh run). Absent when the run completed (or failed) without pausing. The {@link Output} in
     * this case is the agent's clarifying QUESTION, and {@link Success} is `true` (a valid
     * intermediate outcome).
     */
    PausedRunID?: string;
    /**
     * ID of the delegated target-agent run (`MJ: AI Agent Runs`), when one was created. Serialized
     * into the tool result as `runId` so client developer tooling (the call overlay's dev links)
     * can open the underlying run record. Absent when the delegation failed before a run existed.
     */
    RunID?: string;
    /**
     * Artifacts the delegated run produced (when artifact creation is enabled for the target and
     * the run returned a payload). Serialized into the tool result as `artifacts` so the call
     * overlay can auto-open them in artifact tabs. Absent/empty when the run produced none.
     */
    Artifacts?: DelegatedRunArtifact[];
}

/**
 * A non-target tool call routed to the injected {@link RealtimeToolBrokerDeps.ExecuteTool} handler.
 * This is any tool other than `invoke-target-agent` (e.g. a UI/control tool such as `ShowChart`, or
 * a fast server/client tool the co-agent was given directly).
 */
export interface ToolExecutionResult {
    /** The provider call ID this result corresponds to. */
    CallID: string;
    /** Whether the tool executed successfully. */
    Success: boolean;
    /** The textual result to feed back to the model as the tool response. */
    Output: string;
    /** Optional artifacts created or mutated by this direct tool call so the overlay can open/focus them. */
    Artifacts?: DelegatedRunArtifact[];
}

/**
 * Verbose-aware status logging callback.
 */
export type RealtimeStatusLogger = (message: string, verboseOnly?: boolean) => void;

/**
 * Error logging callback.
 */
export type RealtimeErrorLogger = (error: Error | string) => void;

/**
 * The serialized outcome of executing a realtime tool call.
 *
 * {@link RealtimeToolBroker.ExecuteToolCall} returns this so the *transport* layer (server-bridged
 * session or client-direct resolver) can feed {@link ExecutedToolCall.ResultJson} back to the model
 * (e.g. via `IRealtimeSession.SendToolResult`) without knowing anything about how the result was
 * produced.
 */
export interface ExecutedToolCall {
    /**
     * The JSON-stringified tool result, shaped exactly as the model expects: `{ success, output }`
     * on success or `{ success: false, error }` on failure (consistent structured errors so the
     * model can narrate the failure — spoken-error-handling).
     */
    ResultJson: string;
    /** Whether the tool/delegation completed successfully. */
    Success: boolean;
    /**
     * When the delegated target-agent run paused awaiting user feedback, this surfaces the paused
     * run's id (propagated from {@link DelegatedResult.PausedRunID}) so the transport layer can
     * persist it and resume that run on the user's next answer. Absent for non-delegation tools and
     * for delegated runs that completed without pausing.
     */
    PausedRunID?: string;
    /**
     * ID of the delegated target-agent run (propagated from {@link DelegatedResult.RunID}) — also
     * embedded in {@link ResultJson} as `runId`. Absent for non-delegation tools and for
     * delegations that failed before a run was created.
     */
    RunID?: string;
    /**
     * Artifacts the delegated run produced (propagated from {@link DelegatedResult.Artifacts}) —
     * also embedded in {@link ResultJson} as `artifacts: [{ artifactId, artifactVersionId, name }]`.
     * Absent for non-delegation tools and for delegations that produced no artifacts.
     */
    Artifacts?: DelegatedRunArtifact[];
}

/**
 * The injected collaborators the broker needs to execute a tool call.
 *
 * Each member is a seam that decouples the broker from `BaseAgent`/metadata/DB so it can be
 * exercised with mocks. In production, the {@link RealtimeSessionRunner} (and, in P5b, the
 * client-direct server resolver) constructs these from `BaseAgent`-backed implementations.
 */
export interface RealtimeToolBrokerDeps {
    /**
     * Runs the target agent for an `invoke-target-agent` tool call. The broker creates and owns a
     * fresh {@link AbortController} per delegated call and passes its signal in via
     * {@link DelegateToTargetRequest.AbortSignal}; barge-in aborts it. In production this is backed
     * by `BaseAgent.ExecuteSubAgent` (top-level target only — sub-agents are not exposed).
     */
    DelegateToTarget: (request: DelegateToTargetRequest) => Promise<DelegatedResult>;

    /**
     * Executes a non-target tool call (any tool other than `invoke-target-agent`). In production
     * this routes to the co-agent's server/client/UI tool execution under the session's context
     * user.
     */
    ExecuteTool: (call: RealtimeToolCall) => Promise<ToolExecutionResult>;

    /** Optional verbose-aware status logger. */
    LogStatus?: RealtimeStatusLogger;

    /** Optional error logger. */
    LogError?: RealtimeErrorLogger;

    /**
     * Server-enforced tool policy ceiling for this broker (`'full'` default, or `'read-only'`).
     * Stamped onto every {@link DelegateToTargetRequest}.
     */
    ToolPolicy?: RealtimeToolPolicy;

    /** When `true`, stamps `UntrustedExternalSender: true` onto delegated target requests. */
    UntrustedExternalSender?: boolean;
}

/**
 * Executes a single realtime tool call server-side, identically across both audio topologies.
 *
 * Construct with a {@link RealtimeToolBrokerDeps}, then call {@link ExecuteToolCall} per provider
 * tool call. The broker routes the call, owns the abort controller for an in-flight delegated run,
 * and returns the serialized {@link ExecutedToolCall} the transport layer relays back to the model.
 */
export class RealtimeToolBroker {
    private deps: RealtimeToolBrokerDeps;

    /**
     * The abort controllers for ALL currently in-flight delegated runs. The realtime model can emit
     * more than one `invoke-target-agent` call before the first resolves (parallel tool calls), so a
     * single controller would leave the older delegation un-abortable — its stale result would then be
     * relayed on barge-in. Tracking the full set lets {@link AbortInFlight} cancel every in-flight run.
     */
    private readonly inFlightDelegations = new Set<AbortController>();

    /**
     * @param deps The injected collaborators that execute tool calls.
     */
    constructor(deps: RealtimeToolBrokerDeps) {
        this.deps = deps;
    }

    /** Effective tool policy ceiling enforced by this broker (`'full'` or `'read-only'`). */
    public get EffectiveToolPolicy(): RealtimeToolPolicy {
        return this.deps.ToolPolicy === 'read-only' ? 'read-only' : 'full';
    }

    /** `true` when this broker runs under a server-enforced `'read-only'` tool-policy ceiling. */
    public get IsReadOnlyMode(): boolean {
        return this.EffectiveToolPolicy === 'read-only';
    }

    /**
     * Executes a realtime tool call and returns its serialized result.
     *
     * Routes `invoke-target-agent` → {@link RealtimeToolBrokerDeps.DelegateToTarget} (creating and
     * owning a per-call {@link AbortController} so {@link AbortInFlight} can cancel it on barge-in),
     * and every other tool → {@link RealtimeToolBrokerDeps.ExecuteTool}. Always resolves with an
     * {@link ExecutedToolCall} — failures are serialized as structured errors rather than thrown, so
     * the model always receives a consistent `tool_response`.
     *
     * @param call The tool-call request emitted by the model.
     * @returns The serialized result the transport layer relays back to the model.
     */
    public async ExecuteToolCall(call: RealtimeToolCall): Promise<ExecutedToolCall> {
        if (call.ToolName === INVOKE_TARGET_AGENT_TOOL_NAME) {
            return this.runInvokeTarget(call);
        }
        return this.runOtherTool(call);
    }

    /**
     * Aborts the in-flight delegated run's controller (if any).
     *
     * Called by the transport layer on barge-in so a stale delegated result is never narrated into a
     * conversation that has moved on. Safe no-op when no delegation is in flight.
     */
    public AbortInFlight(): void {
        for (const controller of this.inFlightDelegations) {
            controller.abort();
        }
        this.inFlightDelegations.clear();
    }

    /**
     * Delegates an `invoke-target-agent` call to the target agent, owning a fresh
     * {@link AbortController} so {@link AbortInFlight} can cancel the in-flight run on barge-in.
     *
     * @param call The `invoke-target-agent` tool call.
     * @returns The serialized delegation result (or structured error).
     */
    private async runInvokeTarget(call: RealtimeToolCall): Promise<ExecutedToolCall> {
        const controller = new AbortController();
        this.inFlightDelegations.add(controller);
        try {
            const result = await this.deps.DelegateToTarget({
                CallID: call.CallID,
                Arguments: call.Arguments,
                AbortSignal: controller.signal,
                ToolPolicy: this.EffectiveToolPolicy,
                ...(this.deps.UntrustedExternalSender === true ? { UntrustedExternalSender: true } : {}),
            });
            return this.serializeResult(result.Success, result.Output, result.PausedRunID, result.RunID, result.Artifacts);
        } catch (error) {
            this.logError(error, 'delegating to target agent');
            return this.serializeError(error);
        } finally {
            // Remove THIS run's controller (AbortInFlight may already have cleared the whole set).
            this.inFlightDelegations.delete(controller);
        }
    }

    /**
     * Routes a non-target tool call to the injected tool executor.
     *
     * @param call The tool call (any tool other than `invoke-target-agent`).
     * @returns The serialized tool result (or structured error).
     */
    private async runOtherTool(call: RealtimeToolCall): Promise<ExecutedToolCall> {
        try {
            const result = await this.deps.ExecuteTool(call);
            return this.serializeResult(result.Success, result.Output, undefined, undefined, result.Artifacts);
        } catch (error) {
            this.logError(error, `executing tool '${call.ToolName}'`);
            return this.serializeError(error);
        }
    }

    /**
     * Serializes a successful tool/delegation outcome to the model's expected `tool_response` shape.
     *
     * @param success Whether the tool/delegation completed successfully.
     * @param output The textual outcome (narration on success, error text on failure).
     * @param pausedRunID When the delegated run paused awaiting feedback, the paused run's id to
     *   surface for resumption. Omitted for completed runs and non-delegation tools.
     * @param runID ID of the delegated agent run, when one was created. Embedded in the JSON as
     *   `runId` so the client overlay's developer tooling can link to the run record. Omitted for
     *   non-delegation tools.
     * @param artifacts Artifacts the delegated run produced. Embedded in the JSON as
     *   `artifacts: [{ artifactId, artifactVersionId, name }]` so the client overlay can open
     *   them in artifact tabs. Omitted when absent or empty.
     * @returns The serialized result.
     */
    private serializeResult(
        success: boolean,
        output: string,
        pausedRunID?: string,
        runID?: string,
        artifacts?: DelegatedRunArtifact[]
    ): ExecutedToolCall {
        const payload: {
            success: boolean;
            output: string;
            runId?: string;
            artifacts?: {
                artifactId: string;
                artifactVersionId: string;
                name: string;
                artifactTypeName?: string;
                driverClass?: string;
            }[];
        } = { success, output };
        if (runID) {
            payload.runId = runID;
        }
        const hasArtifacts = artifacts != null && artifacts.length > 0;
        if (hasArtifacts) {
            payload.artifacts = artifacts.map(a => ({
                artifactId: a.ArtifactID,
                artifactVersionId: a.ArtifactVersionID,
                name: a.Name,
                ...(a.ArtifactTypeName ? { artifactTypeName: a.ArtifactTypeName } : {}),
                ...(a.DriverClass ? { driverClass: a.DriverClass } : {}),
            }));
        }
        return {
            ResultJson: JSON.stringify(payload),
            Success: success,
            PausedRunID: pausedRunID,
            RunID: runID,
            Artifacts: hasArtifacts ? artifacts : undefined
        };
    }

    /**
     * Serializes a thrown error to a structured error `tool_response` so the model can narrate the
     * failure (consistent with the plan's spoken-error-handling) rather than leaving the call
     * unanswered.
     *
     * @param error The thrown error or message.
     * @returns The serialized error result (always `Success: false`).
     */
    private serializeError(error: Error | string | number | boolean | object | null | undefined): ExecutedToolCall {
        const message = error instanceof Error ? error.message : String(error);
        return { ResultJson: JSON.stringify({ success: false, error: message }), Success: false };
    }

    /**
     * Logs an error via the injected logger (if any), prefixed with the failing operation.
     *
     * @param error The thrown error or message.
     * @param operation A short description of what was being attempted.
     */
    private logError(error: Error | string | number | boolean | object | null | undefined, operation: string): void {
        const message = error instanceof Error ? error.message : String(error);
        this.deps.LogError?.(`RealtimeToolBroker error while ${operation}: ${message}`);
    }
}
