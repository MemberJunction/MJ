/**
 * @fileoverview Type definitions for agent UI commands.
 *
 * This module contains type definitions for UI commands that agents can issue
 * to control the user interface. Commands are divided into two categories:
 * - Actionable Commands: Shown as buttons/links for user to click
 * - Automatic Commands: Execute immediately when received
 *
 * @module @memberjunction/ai-core-plus
 * @author MemberJunction.com
 * @since 2.116.0
 */

/**
 * Union type of all actionable commands.
 *
 * Actionable commands are shown to the user as clickable buttons or links,
 * typically after an agent completes work. They provide easy navigation to
 * created/modified resources or external links.
 *
 * @example
 * ```json
 * {
 *   "actionableCommands": [
 *     {
 *       "type": "open:resource",
 *       "label": "Open Customer Record",
 *       "icon": "fa-user",
 *       "resourceType": "Record",
 *       "resourceId": "abc-123",
 *       "mode": "view"
 *     }
 *   ]
 * }
 * ```
 */
/**
 * Discriminated union of all built-in MemberJunction actionable commands.
 */
export type BuiltInActionableCommand =
    | OpenResourceCommand
    | OpenURLCommand
    | CaptureDataSnapshotCommand
    | ComposeEmailCommand
    | StartTourCommand
    | InvokeUICommand
    | RequestBindingCommand;

/**
 * Union type of all actionable commands, including built-in commands and extensible
 * plugin commands registered by OpenApps, BizApps, or custom packages.
 *
 * Security invariant: plugin commands are strictly {@link ActionableCommand} (triggered
 * explicitly by the user or a headless caller), NEVER {@link AutomaticCommand}.
 */
export type ActionableCommand =
    | BuiltInActionableCommand
    | CustomActionableCommand;

/**
 * Command to open a resource in the MemberJunction UI.
 *
 * This command navigates the user to a specific resource (record, dashboard,
 * report, form, etc.) within the application.
 *
 * @example Opening a record
 * ```json
 * {
 *   "type": "open:resource",
 *   "label": "Open Customer Record",
 *   "icon": "fa-user",
 *   "resourceType": "Record",
 *   "entityName": "Customers",
 *   "resourceId": "customer-123",
 *   "mode": "view"
 * }
 * ```
 *
 * @example Opening a dashboard
 * ```json
 * {
 *   "type": "open:resource",
 *   "label": "View Sales Dashboard",
 *   "icon": "fa-chart-line",
 *   "resourceType": "Dashboard",
 *   "resourceId": "sales-dashboard-456"
 * }
 * ```
 */
export interface OpenResourceCommand {
    /** Command type identifier */
    type: 'open:resource';

    /**
     * Button label shown to the user.
     * Should be clear and action-oriented (e.g., "Open Customer Record", "View Dashboard").
     */
    label: string;

    /**
     * Optional Font Awesome icon class to display on the button.
     * Examples: "fa-user", "fa-chart-line", "fa-file-alt"
     */
    icon?: string;

    /**
     * Type of resource to open.
     */
    resourceType: ResourceType;

    /**
     * Entity name (required for Record type).
     * The exact entity name as defined in MJ metadata.
     * Examples: "Customers", "MJ: AI Agent Runs", "Contacts"
     * Only used when resourceType is 'Record'.
     */
    entityName?: string;

    /**
     * ID of the resource to open.
     * For Record type with a single primary key: that key's value (`entityName` is separate).
     * For other types: The resource identifier (dashboard ID, report ID, etc.).
     * Optional on Record when {@link keys} supplies the primary key.
     */
    resourceId?: string;

    /**
     * Composite (or explicit) primary-key fields for Record type.
     * Keys are entity field names from metadata. When present, these win per field
     * over {@link resourceId}. Use this when the entity PK is not a single `ID`.
     */
    keys?: Record<string, string | number>;

    /**
     * Mode for opening the resource.
     * Only applies to Record type.
     * - 'view': Open in view/read-only mode
     * - 'edit': Open in edit mode
     */
    mode?: 'view' | 'edit';

    /**
     * Optional parameters to pass to the resource.
     * Used for reports (report parameters) and dashboards (filters).
     */
    parameters?: Record<string, any>;
}

/**
 * Types of resources that can be opened in the UI.
 */
export type ResourceType =
    | 'Record'      // Entity record (e.g., Customer, Order)
    | 'Dashboard'   // Dashboard view
    | 'Report'      // Report view
    | 'Form'        // Form view
    | 'View'        // Saved or dynamic view
    | 'App'         // Application (e.g., "data-explorer", "Data Explorer")
    | 'NavItem'     // Application navigation item (e.g., "Queries", "Conversations")
    | 'Artifact'    // Conversation or standalone artifact
    | 'File'        // File or document artifact
    | 'Query'       // Saved query
    | 'Search';     // Universal search

/**
 * Command to open an external URL.
 *
 * This command opens a URL in a new browser tab, useful for linking to
 * external resources like company websites, documentation, or third-party tools.
 *
 * @example
 * ```json
 * {
 *   "type": "open:url",
 *   "label": "Visit Company Website",
 *   "icon": "fa-external-link",
 *   "url": "https://example.com",
 *   "newTab": true
 * }
 * ```
 */
export interface OpenURLCommand {
    /** Command type identifier */
    type: 'open:url';

    /**
     * Button label shown to the user.
     * Should indicate the destination (e.g., "Visit Website", "View Documentation").
     */
    label: string;

    /**
     * Optional Font Awesome icon class to display on the button.
     * Commonly: "fa-external-link" for external links.
     */
    icon?: string;

    /**
     * URL to open.
     * Should be a complete URL including protocol (https://).
     */
    url: string;

    /**
     * Whether to open in a new tab.
     * Default: true
     */
    newTab?: boolean;
}

/**
 * Command requesting the host UI capture a Data Snapshot of the user's current
 * view of an artifact, submit it as a `Data Snapshot` input artifact on the
 * conversation, and resume the conversation so the agent can analyze it.
 *
 * Use this when an analysis-class agent needs the user's on-screen state
 * (filters, drill, sort, selection, scroll position, etc.) to answer accurately
 * but no `Data Snapshot` artifact is attached to the request. The agent emits
 * this command alongside `nextStep: 'Chat'` and a brief `message` explaining
 * why; the chat UI renders a button; on click the host captures the snapshot
 * from the currently-viewed artifact, persists it as a Data Snapshot artifact,
 * attaches it as an `Input` to the next conversation turn, and resumes.
 *
 * Any artifact type that supports snapshotting can be captured this way — the
 * artifact viewer plugin produces the snapshot via its standard contract.
 *
 * @example
 * ```json
 * {
 *   "type": "client:capture-data-snapshot",
 *   "label": "Capture & Submit Data Snapshot",
 *   "icon": "fa-camera",
 *   "artifactId": "abc-123",
 *   "followupMessage": "Now answer the original question with the snapshot data."
 * }
 * ```
 */
export interface CaptureDataSnapshotCommand {
    /** Command type identifier */
    type: 'client:capture-data-snapshot';

    /**
     * Button label shown to the user.
     * Should be clear about the action (e.g., "Capture & Submit Data Snapshot",
     * "Share my current view").
     */
    label: string;

    /**
     * Optional Font Awesome icon class to display on the button.
     * Commonly: "fa-camera" or "fa-image".
     */
    icon?: string;

    /**
     * Optional ID of the artifact to snapshot. When omitted, the host defaults
     * to the most recently attached output artifact on the conversation
     * (typical for single-artifact conversations).
     */
    artifactId?: string;

    /**
     * Optional follow-up text the host should pass back to the agent after
     * the snapshot is attached, so the agent knows what question to answer.
     * If omitted, the host may resume with the most recent user message.
     */
    followupMessage?: string;
}

/**
 * Union type of all automatic commands.
 *
 * Automatic commands execute immediately when received, without user interaction.
 * Used for updating UI state, refreshing data, and showing notifications.
 *
 * @example
 * ```json
 * {
 *   "automaticCommands": [
 *     {
 *       "type": "refresh:data",
 *       "scope": "cache",
 *       "cacheName": "AI"
 *     },
 *     {
 *       "type": "notification",
 *       "message": "Customer created successfully",
 *       "severity": "success"
 *     }
 *   ]
 * }
 * ```
 */
export type AutomaticCommand =
    | RefreshDataCommand
    | ShowNotificationCommand
    | StartTourCommand;

/**
 * Command to refresh data in the UI.
 *
 * This command tells the UI to refresh cached data or reload specific entities.
 * Use after modifying system configuration or entity data.
 *
 * @example Refresh specific entities
 * ```json
 * {
 *   "type": "refresh:data",
 *   "scope": "entity",
 *   "entityNames": ["Customers", "Contacts"]
 * }
 * ```
 *
 * @example Refresh AI cache
 * ```json
 * {
 *   "type": "refresh:data",
 *   "scope": "cache",
 *   "cacheName": "AI"
 * }
 * ```
 */
export interface RefreshDataCommand {
    /** Command type identifier */
    type: 'refresh:data';

    /**
     * Scope of data to refresh:
     * - 'entity': Refresh specific entity data
     * - 'cache': Refresh a named cache
     */
    scope: 'entity' | 'cache';

    /**
     * Array of entity names to refresh.
     * Only used when scope is 'entity'.
     * Example: ["Customers", "Contacts", "Orders"]
     */
    entityNames?: string[];

    /**
     * Name of cache to refresh.
     * Only used when scope is 'cache'.
     */
    cacheName?: CacheName;
}

/**
 * Names of caches that can be refreshed.
 * This list will grow as new caches are added to the system.
 */
export type CacheName =
    | 'Core'     // Core metadata (entities, fields, etc.)
    | 'AI'       // AI metadata (agents, prompts, models, etc.)
    | 'Actions'; // Action metadata (actions, params, etc.)

/**
 * Command to show a notification message to the user.
 *
 * This command displays a toast/notification with a message, typically used
 * to confirm successful operations or alert about errors.
 *
 * @example Success notification
 * ```json
 * {
 *   "type": "notification",
 *   "message": "Customer 'Acme Corp' created successfully",
 *   "severity": "success",
 *   "duration": 3000
 * }
 * ```
 *
 * @example Error notification
 * ```json
 * {
 *   "type": "notification",
 *   "message": "Failed to save changes: Invalid email format",
 *   "severity": "error",
 *   "duration": 5000
 * }
 * ```
 */
export interface ShowNotificationCommand {
    /** Command type identifier */
    type: 'notification';

    /**
     * Message text to display.
     * Keep concise but informative (1-2 sentences).
     */
    message: string;

    /**
     * Severity level affecting icon and color:
     * - 'success': Green with checkmark icon
     * - 'info': Blue with info icon
     * - 'warning': Yellow with warning icon
     * - 'error': Red with error icon
     *
     * Default: 'info'
     */
    severity?: 'success' | 'info' | 'warning' | 'error';

    /**
     * Duration in milliseconds before auto-dismissing.
     * Set to 0 for manual dismiss only.
     * Default: 3000 (3 seconds)
     */
    duration?: number;
}

/**
 * Command offering the user a pre-filled email to send THEMSELVES.
 *
 * The agent drafts; the user sends. Nothing in this path transmits mail — the host opens the
 * user's own compose surface with the fields filled in, and the user decides whether to send.
 * Agents that need to actually send mail should use MJ's Communication providers instead.
 *
 * Deliberately carries NO target field (no "open in Outlook Web", no "use the in-app composer").
 * Which compose surface opens is the HOST's decision, so retargeting later — a Gmail/Outlook web
 * deep link, an in-app composer — is a change in one handler rather than a migration across every
 * agent that ever emitted one of these.
 *
 * Bodies are PLAIN TEXT. The `mailto:` scheme has no HTML body parameter, so markdown an agent
 * emits will appear literally in the user's compose window; instruct agents accordingly.
 *
 * @example
 * ```json
 * {
 *   "type": "compose:email",
 *   "label": "Open draft in Mail",
 *   "icon": "fa-envelope",
 *   "to": ["bob@example.com"],
 *   "subject": "Membership renewal",
 *   "body": "Hi Bob,\n\nYour membership renews on [date]."
 * }
 * ```
 */
export interface ComposeEmailCommand {
    /** Command type identifier */
    type: 'compose:email';
    /**
     * Button label shown to the user.
     * Should make clear that a draft opens rather than anything being sent
     * (e.g. "Open draft in Mail"), never "Send email".
     */
    label: string;
    /**
     * Optional Font Awesome icon class to display on the button.
     * Commonly: "fa-envelope".
     */
    icon?: string;
    /**
     * Recipient addresses.
     *
     * OMIT this when the address is not known. The compose window then opens with an empty To
     * field for the user to fill, which is the safe outcome — a guessed address does not fail
     * loudly, it delivers the user's message to a stranger.
     */
    to?: string[];
    /** Carbon-copy addresses. Same rule as {@link to}: omit rather than guess. */
    cc?: string[];
    /**
     * Blind-carbon-copy addresses. Same rule as {@link to}: omit rather than guess.
     *
     * CAUTION: `bcc` is honored INCONSISTENTLY by mail clients — Outlook's desktop handler is
     * known to drop it — and it fails silently, exactly like the truncation case above. Do not use
     * it for anything that must happen (a compliance or archive copy); the user will send believing
     * the copy went out.
     */
    bcc?: string[];
    /** Subject line. */
    subject?: string;
    /** Body text. PLAIN TEXT only — see the note on this interface. */
    body?: string;
    /**
     * Optional artifact holding the full draft.
     *
     * Actionable commands render only on a conversation's LAST message, so this button disappears
     * as soon as the user asks a follow-up. When the draft is too long to survive a `mailto:` URL
     * (see {@link MAILTO_MAX_URL_LENGTH}) the host falls back to opening this artifact instead,
     * and it is also what keeps the draft reachable after the turn has moved on.
     */
    artifactId?: string;
}

/**
 * Command to launch a MemberJunction Guided Tour in the host UI.
 *
 * May be returned as an actionable command (rendered as a "Show me" button) or
 * as an automatic command (launching the tour immediately when permitted).
 *
 * @example
 * ```json
 * {
 *   "type": "start:tour",
 *   "TourKey": "sales.close-won",
 *   "Mode": "Visual",
 *   "Label": "Show me how to close a deal"
 * }
 * ```
 */
export interface StartTourCommand {
    /** Command type identifier */
    type: 'start:tour';

    /** Unique stable TourKey of the Guided Tour to start */
    TourKey: string;

    /** Guidance mode for the tour session */
    Mode?: 'Visual' | 'Chat' | 'Voice';

    /** Optional StepKey to start the tour at */
    StartAtStepKey?: string;

    /** Optional button label shown to the user when rendered as an actionable command */
    Label?: string;

    /** Optional lowercase label alias for uniform actionable-command rendering */
    label?: string;

    /** Optional Font Awesome icon class to display on the button */
    icon?: string;
}

/**
 * Generic, pluggable UI command that dispatches to a client-side handler registered via
 * MemberJunction's `@RegisterClass(BaseActionableCommandHandler, '<handler>')` pattern.
 *
 * Keeps `ActionableCommand` and generic chat UI components 100% domain-agnostic: any app,
 * feature, or OpenApp can register interactive workflows (OAuth consent popups, wizards,
 * confirmation dialogs, integrations) under a namespaced `handler` key without modifying
 * `@memberjunction/ai-core-plus` or `@memberjunction/ng-conversations`.
 *
 * @example
 * ```json
 * {
 *   "type": "invoke:handler",
 *   "handler": "connected-accounts:oauth-consent",
 *   "label": "Grant Microsoft 365 Permissions",
 *   "icon": "fa-key",
 *   "variant": "primary",
 *   "params": {
 *     "accountTypeCode": "microsoft365",
 *     "requestedScopes": ["Mail.ReadWrite"]
 *   },
 *   "onSuccessPrompt": "Permissions granted — please retry organizing my inbox."
 * }
 * ```
 */
export interface InvokeUICommand {
    /** Command type identifier */
    type: 'invoke:handler';

    /**
     * Namespaced handler registration key matched against
     * `@RegisterClass(BaseActionableCommandHandler, handler)` (e.g. `'connected-accounts:oauth-consent'`).
     */
    handler: string;

    /**
     * Button label shown to the user.
     */
    label: string;

    /**
     * Optional Font Awesome icon class to display on the button (e.g., `'fa-key'`).
     */
    icon?: string;

    /**
     * Visual prominence hint for rendering the action button.
     */
    variant?: 'primary' | 'secondary' | 'outline';

    /**
     * Domain-specific parameters forwarded to the registered handler.
     */
    params?: Record<string, unknown>;

    /**
     * Optional follow-up message offered or sent to the conversation when the handler
     * succeeds and signals `shouldTriggerFollowUp: true`.
     */
    onSuccessPrompt?: string;
}

/**
 * Practical ceiling on the length of a `mailto:` URL, in characters.
 *
 * This is an observed floor across mail clients, not a published figure; Outlook on Windows binds
 * first. It exists because of a specific and silent failure: a client handed a URL past its limit
 * does NOT refuse it — it opens a draft with the body TRUNCATED, and the user sends half a message
 * without noticing. Hosts must check {@link IsMailtoURLWithinLimit} and fall back to the artifact
 * rather than risk that.
 */
export const MAILTO_MAX_URL_LENGTH = 1800;

/**
 * Build a `mailto:` URL from a compose-email command.
 *
 * Recipients are comma-joined into the path; everything else rides in the query string. Every
 * field is percent-encoded, because subjects and bodies routinely contain `&`, `#` and `+`, each
 * of which silently corrupts the parse if left raw.
 *
 * Note that encoding INFLATES the text — every space becomes `%20`, every newline `%0A` — so a
 * body of roughly 1,000 characters already yields a ~1,450-character URL. Agents should be told a
 * body ceiling near 1,000, not one near {@link MAILTO_MAX_URL_LENGTH}.
 */
export interface MailtoURLResult {
    /** The built `mailto:` URL. */
    url: string;
    /**
     * Whether {@link url} is short enough for a mail client to open without truncating the body.
     * When false the caller must NOT open it — show the full draft another way.
     */
    withinLimit: boolean;
}

export function BuildMailtoURL(command: Pick<ComposeEmailCommand, 'to' | 'cc' | 'bcc' | 'subject' | 'body'>): MailtoURLResult {
    const clean = (values?: string[]): string[] => (values ?? []).map((v) => v.trim()).filter((v) => v.length > 0);
    const params: string[] = [];

    const addList = (key: string, values?: string[]): void => {
        const list = clean(values);
        if (list.length > 0) {
            params.push(`${key}=${encodeURIComponent(list.join(','))}`);
        }
    };

    addList('cc', command.cc);
    addList('bcc', command.bcc);
    if (command.subject) {
        params.push(`subject=${encodeURIComponent(command.subject)}`);
    }
    if (command.body) {
        params.push(`body=${encodeURIComponent(command.body)}`);
    }

    // Encoded, then `@` restored: `@` is legal in an addr-spec (RFC 6068) and every other mailto
    // builder leaves it, but a registered web-mail protocol handler that does not percent-decode
    // the path would put a literal `a%40x.com` in the user's To field. Everything else stays
    // encoded, so an address carrying a delimiter still cannot break the URL.
    const path = clean(command.to).map((r) => encodeURIComponent(r).replace(/%40/g, '@')).join(',');
    const query = params.length > 0 ? `?${params.join('&')}` : '';
    const url = `mailto:${path}${query}`;
    // The verdict rides WITH the URL on purpose. A separate opt-in check is one a caller can
    // forget, and forgetting it silently reintroduces the truncated-body bug the limit exists to
    // prevent — so the only way to get a URL from here is to also be handed whether it is safe.
    return { url, withinLimit: IsMailtoURLWithinLimit(url) };
}

/**
 * Whether a `mailto:` URL is short enough that the mail client will not truncate the body.
 *
 * {@link BuildMailtoURL} already reports this as `withinLimit`, so prefer that; this is exported
 * for a caller holding a URL it did not build here.
 */
export function IsMailtoURLWithinLimit(url: string): boolean {
    return url.length <= MAILTO_MAX_URL_LENGTH;
}


/**
 * Detected remediation state hint for a {@link RequestBindingCommand}.
 * UI surfaces always re-hydrate live account, org-enablement, and binding state on mount,
 * treating this hint as an initial display cue only.
 */
export type BindingRequestStateHint =
    | 'ready_to_bind'
    | 'expand_scopes'
    | 'reconnect_required'
    | 'connect_and_bind'
    | 'org_disabled';

/**
 * Actionable command requesting user approval to connect a provider account and/or bind
 * specific OAuth scopes to an AI Agent or Application inline in chat, in a modal dialog,
 * or in a slide-in drawer.
 *
 * Security invariants:
 * - Strictly an {@link ActionableCommand} (never automatic); requires an explicit user click
 *   or authenticated headless approval.
 * - Server sanitization (`RequestBindingCommandHandler`) ignores raw LLM `principalName`,
 *   stamps `principalId` and `principalName` from trusted MJ metadata, flags cross-principal
 *   requests with `isCrossPrincipalRequest: true`, and filters `requiredScopes` fail-closed.
 *
 * @example
 * ```json
 * {
 *   "type": "request:binding",
 *   "label": "Allow Chief of Staff to access Microsoft 365",
 *   "provider": "microsoft365",
 *   "requiredScopes": ["Mail.Read", "Calendars.Read"],
 *   "reason": "Read your inbox and today's calendar to build your morning briefing.",
 *   "onSuccessPrompt": "Access approved — please check my Microsoft 365 inbox and calendar now."
 * }
 * ```
 */
export interface RequestBindingCommand {
    /** Command type identifier for connected-account binding requests. */
    type: 'request:binding';

    /** Card headline and fallback button label for hosts that do not render inline binding cards. */
    label: string;

    /** Optional Font Awesome icon class for fallback button hosts (e.g., `'fa-plug'`). */
    icon?: string;

    /** Connected Account Type code or canonical provider name (e.g., 'microsoft365', 'google', 'slack'). */
    provider: string;

    /** Specific OAuth/provider scopes requested for this task (e.g., `['Mail.Read', 'Calendars.Read']`). */
    requiredScopes: string[];

    /** Concise plain-text explanation of why access is needed (capped server-side; never rendered as HTML). */
    reason?: string;

    /** Optional specific connected account ID when the user has multiple accounts of this type. */
    connectedAccountId?: string;

    /** Target principal category. Defaults server-side to 'agent'. */
    principalType?: 'agent' | 'application';

    /**
     * Target principal ID. Defaults server-side to the executing agent's ID and is always
     * verified against MJ metadata before persisting.
     */
    principalId?: string;

    /** Server-stamped display name resolved from trusted MJ metadata (never trusted from raw LLM output). */
    principalName?: string;

    /** Server-stamped flag set to `true` when an agent requests binding for a DIFFERENT principal. */
    isCrossPrincipalRequest?: boolean;

    /** Server-stamped display name of the requesting agent when `isCrossPrincipalRequest === true`. */
    requestingAgentName?: string;

    /** Optional state hint stamped by deterministic tool-error upgrade; UI always re-hydrates live state. */
    detectedStateHint?: BindingRequestStateHint;

    /** Optional follow-up user prompt offered via 1-click "Continue with <Agent>" after approval. */
    onSuccessPrompt?: string;

    /** Provenance tag stamped by the agent runtime ('agent' | 'tool_error'). */
    origin?: 'agent' | 'tool_error';
}

/**
 * Extensible actionable command shape for OpenApps, BizApps, and custom packages.
 *
 * Custom plugins declare a namespaced `type` (for example `'fpna:approve-scenario'` or
 * `'crm:confirm-merge'`), register a server handler via
 * `@RegisterClass(BaseServerActionableCommandHandler, '<type>')`, and optionally register an
 * inline UI card renderer via `@RegisterClass(BaseActionableCommandRenderer, '<type>')`.
 *
 * Hosts that do not have a specialized card renderer fall back cleanly to a standard button
 * showing `label` (and `icon` if supplied).
 */
declare const CUSTOM_ACTIONABLE_COMMAND_BRAND: unique symbol;

/**
 * Branded namespaced command type string for OpenApp/BizApp/plugin actionable commands
 * (for example `'fpna:approve-scenario'`).
 *
 * Branding preserves TypeScript discriminated-union narrowing (`if (cmd.type === 'open:resource')`)
 * across all built-in callers and downstream applications without breaking compatibility.
 * Construct custom plugin commands with {@link CreateCustomActionableCommand}.
 */
export type CustomActionableCommandType = `${string}:${string}` & {
    readonly [CUSTOM_ACTIONABLE_COMMAND_BRAND]: true;
};

/**
 * Input shape accepted by {@link CreateCustomActionableCommand}.
 */
export interface CustomActionableCommandInput {
    /** Namespaced custom command type identifier (for example `'fpna:approve-scenario'`). */
    type: `${string}:${string}`;

    /** Human-readable headline / fallback button label shown to the user. */
    label: string;

    /** Optional Font Awesome icon class (e.g. `'fa-solid fa-check-circle'`). */
    icon?: string;

    /** Optional structured domain payload carried by the plugin command. */
    payload?: Record<string, unknown>;

    /** Optional plugin metadata (version, correlation IDs, display hints). */
    metadata?: Record<string, unknown>;

    /** Optional follow-up message offered after the user completes the plugin workflow. */
    onSuccessPrompt?: string;
}

export interface CustomActionableCommand {
    /**
     * Namespaced custom command type identifier (for example `'fpna:approve-scenario'`).
     * Must not collide with built-in MJ command types.
     */
    type: CustomActionableCommandType;

    /** Human-readable headline / fallback button label shown to the user. */
    label: string;

    /** Optional Font Awesome icon class (e.g. `'fa-solid fa-check-circle'`). */
    icon?: string;

    /** Optional structured domain payload carried by the plugin command. */
    payload?: Record<string, unknown>;

    /** Optional plugin metadata (version, correlation IDs, display hints). */
    metadata?: Record<string, unknown>;

    /** Optional follow-up message offered after the user completes the plugin workflow. */
    onSuccessPrompt?: string;
}

/**
 * Constructs a strongly-typed {@link CustomActionableCommand} for an OpenApp, BizApp, or
 * custom plugin command type (for example `'fpna:approve-scenario'`).
 * Throws if `input.type` collides with one of MemberJunction's built-in command types.
 */
export function CreateCustomActionableCommand(
    input: CustomActionableCommandInput
): CustomActionableCommand {
    if (BUILT_IN_ACTIONABLE_COMMAND_TYPES.has(input.type)) {
        throw new Error(
            `Cannot create CustomActionableCommand with built-in command type "${input.type}".`
        );
    }
    return {
        ...input,
        type: input.type as CustomActionableCommandType,
    };
}

/** Built-in actionable command type discriminants. */
export const BUILT_IN_ACTIONABLE_COMMAND_TYPES: ReadonlySet<string> = new Set([
    'open:resource',
    'open:url',
    'client:capture-data-snapshot',
    'compose:email',
    'start:tour',
    'invoke:handler',
    'request:binding',
]);

/** Type guard for {@link RequestBindingCommand}. */
export function IsRequestBindingCommand(
    command: ActionableCommand | null | undefined
): command is RequestBindingCommand {
    return Boolean(command && command.type === 'request:binding');
}

/** Type guard for {@link OpenResourceCommand}. */
export function IsOpenResourceCommand(
    command: ActionableCommand | null | undefined
): command is OpenResourceCommand {
    return Boolean(command && command.type === 'open:resource');
}

/** Type guard for {@link OpenURLCommand}. */
export function IsOpenURLCommand(
    command: ActionableCommand | null | undefined
): command is OpenURLCommand {
    return Boolean(command && command.type === 'open:url');
}

/** Type guard for {@link InvokeUICommand}. */
export function IsInvokeUICommand(
    command: ActionableCommand | null | undefined
): command is InvokeUICommand {
    return Boolean(command && command.type === 'invoke:handler');
}

/** Returns `true` when `command` is one of MemberJunction's built-in actionable command types. */
export function IsBuiltInActionableCommand(
    command: ActionableCommand | null | undefined
): command is BuiltInActionableCommand {
    return Boolean(command && BUILT_IN_ACTIONABLE_COMMAND_TYPES.has(command.type));
}

/** Returns `true` when `command` is an OpenApp/BizApp/custom plugin actionable command. */
export function IsCustomActionableCommand(
    command: ActionableCommand | null | undefined
): command is CustomActionableCommand {
    return Boolean(
        command &&
        typeof command.type === 'string' &&
        command.type.includes(':') &&
        !BUILT_IN_ACTIONABLE_COMMAND_TYPES.has(command.type)
    );
}

/**
 * Validates that an unknown JSON value has the minimum shape of an {@link ActionableCommand}
 * (plain object with a non-empty string `type`).
 */
function isValidActionableCommandObject(value: unknown): value is ActionableCommand {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return false;
    }
    const candidate = value as Record<string, unknown>;
    return typeof candidate['type'] === 'string' && candidate['type'].trim().length > 0;
}

/**
 * Parses an actionable commands payload from either a JSON string (such as
 * `MJConversationDetailEntity.ActionableCommands` or GraphQL `actionableCommandsJSON`)
 * or an already-parsed array. Malformed JSON or non-command entries are dropped safely.
 */
export function ParseActionableCommands(
    raw: string | readonly ActionableCommand[] | null | undefined
): ActionableCommand[] {
    if (!raw) {
        return [];
    }
    if (Array.isArray(raw)) {
        return raw.filter(isValidActionableCommandObject);
    }
    if (typeof raw !== 'string') {
        return [];
    }
    const trimmed = raw.trim();
    if (!trimmed) {
        return [];
    }
    try {
        const parsed: unknown = JSON.parse(trimmed);
        if (!Array.isArray(parsed)) {
            return [];
        }
        return parsed.filter(isValidActionableCommandObject);
    } catch {
        return [];
    }
}

/**
 * Serializes an array of {@link ActionableCommand} objects to JSON, returning `null` when
 * the array is empty or contains no valid commands.
 */
export function SerializeActionableCommands(
    commands: readonly ActionableCommand[] | null | undefined
): string | null {
    const valid = ParseActionableCommands(commands);
    return valid.length > 0 ? JSON.stringify(valid) : null;
}

/**
 * Filters a raw JSON string or command array to all actionable commands matching `commandType`.
 *
 * @example
 * ```ts
 * const bindingRequests = GetActionableCommandsByType<RequestBindingCommand>(
 *     result.actionableCommands,
 *     'request:binding'
 * );
 * ```
 */
export function GetActionableCommandsByType<T extends ActionableCommand = ActionableCommand>(
    commands: string | readonly ActionableCommand[] | null | undefined,
    commandType: string
): T[] {
    const normalized = commandType.trim();
    if (!normalized) {
        return [];
    }
    return ParseActionableCommands(commands).filter((cmd) => cmd.type === normalized) as T[];
}

/**
 * Returns the first actionable command matching `commandType`, or `undefined` if none is present.
 */
export function FindActionableCommand<T extends ActionableCommand = ActionableCommand>(
    commands: string | readonly ActionableCommand[] | null | undefined,
    commandType: string
): T | undefined {
    return GetActionableCommandsByType<T>(commands, commandType)[0];
}

/**
 * Extracts {@link ActionableCommand} entries from an `ExecuteAgentResult`, a GraphQL
 * `AIAgentRunResult` (`{ result, actionableCommandsJSON }`), or a raw JSON string.
 * Designed for headless server services, CLI tools, and GraphQL clients.
 */
export function ExtractActionableCommandsFromAgentResult(
    agentResult:
        | {
              actionableCommands?: readonly ActionableCommand[] | null;
              actionableCommandsJSON?: string | null;
              result?: string | null;
          }
        | string
        | null
        | undefined
): ActionableCommand[] {
    if (!agentResult) {
        return [];
    }
    if (typeof agentResult === 'string') {
        const direct = ParseActionableCommands(agentResult);
        if (direct.length > 0) {
            return direct;
        }
        try {
            const parsed = JSON.parse(agentResult) as { actionableCommands?: readonly ActionableCommand[] };
            return ParseActionableCommands(parsed?.actionableCommands);
        } catch {
            return [];
        }
    }
    if (Array.isArray(agentResult.actionableCommands) && agentResult.actionableCommands.length > 0) {
        return ParseActionableCommands(agentResult.actionableCommands);
    }
    if (typeof agentResult.actionableCommandsJSON === 'string' && agentResult.actionableCommandsJSON.trim()) {
        return ParseActionableCommands(agentResult.actionableCommandsJSON);
    }
    if (typeof agentResult.result === 'string' && agentResult.result.trim()) {
        return ExtractActionableCommandsFromAgentResult(agentResult.result);
    }
    return [];
}
