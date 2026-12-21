/**
 * JSON shapes for Agent Endpoints (`MJ: Communication Endpoints.AgentMetadataJSON`)
 * and Workflows Enrollment (`MJ: Workflow Enrollments.Configuration`).
 *
 * This file is the JSONType source. EntityField.JSONTypeDefinition stores it
 * verbatim, and CodeGen emits it inline, so it cannot import another file.
 */

/** `CommunicationEndpoint.AgentMetadataJSON` — discovery and capability metadata for AI Agent endpoints. */
export interface ICommunicationAgentEndpointMetadata {
    /** Well-known A2A agent card URL or discovery endpoint. */
    AgentCardURL?: string;
    /** Supported structured payload MIME types or schema URIs. */
    SupportedSchemas?: string[];
    /** Authentication scheme hint for direct A2A/MCP/Webhook dispatch (never stores secrets). */
    AuthScheme?: string;
    /** Optional `MJ: Credentials` ID used when dispatching directly to this agent endpoint. */
    CredentialID?: string;
    /** Whether dual-format (human HTML + machine JSON-LD/A2A envelope) dispatch is preferred. */
    PreferDualFormat?: boolean;
    /** Extensible agent endpoint metadata. */
    Custom?: Record<string, unknown>;
}

/** `WorkflowEnrollment.Configuration` — enrollment input overrides, goal-exit rules, and run settings. */
export interface IWorkflowEnrollmentConfiguration {
    /** Initial context inputs passed into the Flow AI Agent root Task. */
    ContextInputs?: Record<string, unknown>;
    /** Re-enrollment policy applied when evaluating duplicates. */
    ReenrollmentPolicy?: 'Once' | 'Cooldown' | 'Multiple';
    /** Cooldown duration in hours when ReenrollmentPolicy is Cooldown. */
    CooldownHours?: number;
    /** Optional goal-exit signal definitions (for example EngagementEvent types that terminate the enrollment cleanly). */
    GoalExitRules?: Array<{
        EventType?: string;
        SourceEntityID?: string;
        SourceRecordID?: string;
        ExitReason?: string;
    }>;
    /** Optional campaign or split-test correlation attributes propagated to outbound messages. */
    CorrelationData?: Record<string, unknown>;
    /** Extensible workflow enrollment settings. */
    Custom?: Record<string, unknown>;
}
