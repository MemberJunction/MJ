```ts
type ActionableCommand =
    | OpenResourceCommand
    | OpenURLCommand
    | CaptureDataSnapshotCommand
    | ComposeEmailCommand
    | StartTourCommand
    | InvokeUICommand;

interface OpenResourceCommand {
    type: 'open:resource';  // Command type identifier
    label: string;  // Button label shown to the user.
    icon?: string;  // Optional Font Awesome icon class to display on the button.
    resourceType: ResourceType;  // Type of resource to open.
    entityName?: string;  // Entity name (required for Record type).
    resourceId?: string;  // ID of the resource to open.
    keys?: Record<string, string | number>;  // Composite (or explicit) primary-key fields for Record type.
    mode?: 'view' | 'edit';  // Mode for opening the resource.
    parameters?: Record<string, any>;  // Optional parameters to pass to the resource.
}

type ResourceType =
    | 'Record'  // Entity record (e.g., Customer, Order)
    | 'Dashboard'  // Dashboard view
    | 'Report'  // Report view
    | 'Form'  // Form view
    | 'View'  // Saved or dynamic view
    | 'App'  // Application (e.g., "data-explorer", "Data Explorer")
    | 'NavItem'  // Application navigation item (e.g., "Queries", "Conversations")
    | 'Artifact'  // Conversation or standalone artifact
    | 'File'  // File or document artifact
    | 'Query'  // Saved query
    | 'Search';  // Universal search

interface OpenURLCommand {
    type: 'open:url';  // Command type identifier
    label: string;  // Button label shown to the user.
    icon?: string;  // Optional Font Awesome icon class to display on the button.
    url: string;  // URL to open.
    newTab?: boolean;  // Whether to open in a new tab.
}

interface CaptureDataSnapshotCommand {
    type: 'client:capture-data-snapshot';  // Command type identifier
    label: string;  // Button label shown to the user.
    icon?: string;  // Optional Font Awesome icon class to display on the button.
    artifactId?: string;  // Optional ID of the artifact to snapshot. When omitted, the host defaults
    followupMessage?: string;  // Optional follow-up text the host should pass back to the agent after
}

type AutomaticCommand =
    | RefreshDataCommand
    | ShowNotificationCommand
    | StartTourCommand;

interface RefreshDataCommand {
    type: 'refresh:data';  // Command type identifier
    scope: 'entity' | 'cache';  // Scope of data to refresh:
    entityNames?: string[];  // Array of entity names to refresh.
    cacheName?: CacheName;  // Name of cache to refresh.
}

type CacheName =
    | 'Core'  // Core metadata (entities, fields, etc.)
    | 'AI'  // AI metadata (agents, prompts, models, etc.)
    | 'Actions';  // Action metadata (actions, params, etc.)

interface ShowNotificationCommand {
    type: 'notification';  // Command type identifier
    message: string;  // Message text to display.
    severity?: 'success' | 'info' | 'warning' | 'error';  // Severity level affecting icon and color:
    duration?: number;  // Duration in milliseconds before auto-dismissing.
}

interface ComposeEmailCommand {
    type: 'compose:email';  // Command type identifier
    label: string;  // Button label shown to the user.
    icon?: string;  // Optional Font Awesome icon class to display on the button.
    to?: string[];  // Recipient addresses.
    cc?: string[];  // Carbon-copy addresses. Same rule as {@link to}: omit rather than guess.
    bcc?: string[];  // Blind-carbon-copy addresses. Same rule as {@link to}: omit rather than guess.
    subject?: string;  // Subject line.
    body?: string;  // Body text. PLAIN TEXT only — see the note on this interface.
    artifactId?: string;  // Optional artifact holding the full draft.
}

interface StartTourCommand {
    type: 'start:tour';  // Command type identifier
    TourKey: string;  // Unique stable TourKey of the Guided Tour to start
    Mode?: 'Visual' | 'Chat' | 'Voice';  // Guidance mode for the tour session
    StartAtStepKey?: string;  // Optional StepKey to start the tour at
    Label?: string;  // Optional button label shown to the user when rendered as an actionable command
    label?: string;  // Optional lowercase label alias for uniform actionable-command rendering
    icon?: string;  // Optional Font Awesome icon class to display on the button
}

interface InvokeUICommand {
    type: 'invoke:handler';  // Command type identifier
    handler: string;  // Namespaced handler registration key matched against
    label: string;  // Button label shown to the user.
    icon?: string;  // Optional Font Awesome icon class to display on the button (e.g., `'fa-key'`).
    variant?: 'primary' | 'secondary' | 'outline';  // Visual prominence hint for rendering the action button.
    params?: Record<string, unknown>;  // Domain-specific parameters forwarded to the registered handler.
    onSuccessPrompt?: string;  // Optional follow-up message offered or sent to the conversation when the handler
}

interface MailtoURLResult {
    url: string;  // The built `mailto:` URL.
    withinLimit: boolean;  // Whether {@link url} is short enough for a mail client to open without truncating the body.
}
```
