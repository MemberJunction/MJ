/**
 * Pure artifact tool classification validation and authorization matrix (§4.1–4.3).
 *
 * Enforces explicit boolean `Mutates` + typed `Permission` pairs on every tool definition,
 * rejects unknown or contradictory classifications (no fallback to read), and requires
 * trusted runtime identity checks — including exact Agent Manager identity for Workflow edits.
 *
 * Prepared in PR1-M04 without altering the active `GovernedArtifactService` dispatch chain
 * until the atomic inheritance switch slice.
 */

import { NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import type { ArtifactToolDefinition } from '@memberjunction/ai-core-plus';

/** Authoritative permission discriminator required on every classified artifact tool (§4.1). */
export type ArtifactToolPermission =
    | 'read'
    | 'edit'
    | 'comment'
    | 'propose'
    | 'resolve-thread'
    | 'create-draft';

/** Artifact tool definition augmented with explicit mutation & permission classification (§4.1). */
export interface ClassifiedArtifactToolDefinition extends ArtifactToolDefinition {
    Mutates: boolean;
    Permission: ArtifactToolPermission;
}

/** Authoritative metadata ID for the Agent Manager agent (`metadata/agents/.agent-manager.json`, §4.1). */
export const AGENT_MANAGER_AGENT_ID = 'e1691ae0-00bb-4414-a74d-f7f36d348a06';

/** Authoritative display name for the Agent Manager agent (§4.1). */
export const AGENT_MANAGER_AGENT_NAME = 'Agent Manager';

/** Valid tool permissions whose `Mutates` flag must be `true`. */
const MUTATING_PERMISSIONS: ReadonlySet<ArtifactToolPermission> = new Set<ArtifactToolPermission>([
    'edit',
    'comment',
    'propose',
    'resolve-thread',
    'create-draft',
]);

/** Exhaustive set of recognized `ArtifactToolPermission` values. */
const VALID_PERMISSIONS: ReadonlySet<string> = new Set<string>([
    'read',
    'edit',
    'comment',
    'propose',
    'resolve-thread',
    'create-draft',
]);

/** Structural validation issue for a tool definition or catalog. */
export interface ArtifactToolValidationIssue {
    ToolName: string;
    Code: 'missing-name' | 'missing-mutates' | 'invalid-permission' | 'contradictory-classification' | 'duplicate-tool';
    Message: string;
}

/** Result of validating an artifact tool catalog. */
export interface ArtifactToolCatalogValidationResult {
    Valid: boolean;
    Issues: readonly ArtifactToolValidationIssue[];
}

/** Trusted runtime execution context evaluated by the pure authorization gate (§4.1). */
export interface ArtifactToolAuthorizationContext {
    /** Trusted leaf artifact type name resolved from metadata (never client/model supplied). */
    LeafTypeName: string;
    /** Route through which the tool was invoked (`inspect` strictly blocks all mutating tools). */
    Route: 'inspect' | 'mutate' | 'create' | 'comment' | 'delegated' | 'realtime' | 'batch';
    /** Whether a valid request-scoped metadata provider is present. */
    HasProvider: boolean;
    /** Trusted authenticated user ID (required for every non-anonymous operation). */
    ActorUserID?: string | null;
    /** Whether the acting user has current edit rights on the target artifact. */
    CanEdit: boolean;
    /** Whether the acting user has current read rights on the target artifact. */
    CanRead: boolean;
    /** Whether the acting user has explicit conversation/thread comment rights. */
    CanComment: boolean;
    /** Whether the host permits comment-only reviewers to submit suggestions without edit access. */
    CanPropose: boolean;
    /** Whether the acting user is the thread author or an editor permitted to resolve threads. */
    CanResolveThread: boolean;
    /** Whether the acting user is authorized to create a new draft (e.g. Workflow draft creation). */
    CanCreateDraft?: boolean;
    /** Whether the invocation is running inside an authenticated agent run. */
    IsAgentRun: boolean;
    /** Trusted runtime agent ID bound to the active `MJ: AI Agent Runs` row (never from tool args). */
    TrustedAgentID?: string | null;
    /** Trusted runtime agent name bound to the active `MJ: AI Agent Runs` row (never from tool args). */
    TrustedAgentName?: string | null;
    /** Tool-supplied input keys checked to reject forged actor/owner/agent identity fields (§4.1). */
    RawInputKeys?: readonly string[];
}

/** Decision returned by {@link AuthorizeArtifactToolInvocation}. */
export interface ArtifactToolAuthorizationDecision {
    Allowed: boolean;
    Code:
        | 'allowed'
        | 'unclassified-tool'
        | 'invalid-definition'
        | 'missing-context'
        | 'forged-identity-input'
        | 'inspect-blocks-mutation'
        | 'read-denied'
        | 'edit-denied'
        | 'comment-denied'
        | 'propose-denied'
        | 'resolve-thread-denied'
        | 'create-draft-denied'
        | 'workflow-requires-agent-manager';
    Reason: string;
}

/** Reserved identity/privilege fields that model tool arguments must never supply (§4.1). */
const FORBIDDEN_INPUT_IDENTITY_KEYS: ReadonlySet<string> = new Set<string>([
    'actoruserid',
    'owneruserid',
    'iseditor',
    'agentid',
    'agentname',
    'agentrunid',
    'contextuser',
]);

/**
 * Validates a single artifact tool definition's `Mutates` boolean and `Permission` pair (§4.1).
 * Pure reads must have `Mutates: false`; all persistent mutations must have `Mutates: true`.
 */
export function ValidateArtifactToolDefinition(
    definition: Partial<ClassifiedArtifactToolDefinition> | null | undefined,
): ArtifactToolValidationIssue[] {
    const issues: ArtifactToolValidationIssue[] = [];
    const name = typeof definition?.name === 'string' ? definition.name.trim() : '';
    if (!name) {
        issues.push({
            ToolName: '(unnamed)',
            Code: 'missing-name',
            Message: 'Artifact tool definition must have a non-empty name.',
        });
        return issues;
    }

    if (typeof definition?.Mutates !== 'boolean') {
        issues.push({
            ToolName: name,
            Code: 'missing-mutates',
            Message: `Tool "${name}" is missing required boolean Mutates classification.`,
        });
    }

    if (typeof definition?.Permission !== 'string' || !VALID_PERMISSIONS.has(definition.Permission)) {
        issues.push({
            ToolName: name,
            Code: 'invalid-permission',
            Message: `Tool "${name}" has missing or invalid Permission "${String(definition?.Permission)}".`,
        });
        return issues;
    }

    const perm = definition.Permission as ArtifactToolPermission;
    if (typeof definition.Mutates === 'boolean') {
        const expectedMutates = MUTATING_PERMISSIONS.has(perm);
        if (definition.Mutates !== expectedMutates) {
            issues.push({
                ToolName: name,
                Code: 'contradictory-classification',
                Message: `Tool "${name}" declares Permission "${perm}" (requires Mutates=${expectedMutates}) but has Mutates=${definition.Mutates}.`,
            });
        }
    }

    return issues;
}

/** Validates an entire catalog of artifact tool definitions, catching duplicates and invalid pairs (§4.1). */
export function ValidateArtifactToolCatalog(
    definitions: readonly (Partial<ClassifiedArtifactToolDefinition> | null | undefined)[],
): ArtifactToolCatalogValidationResult {
    const issues: ArtifactToolValidationIssue[] = [];
    const seenNames = new Set<string>();

    for (const def of definitions) {
        const defIssues = ValidateArtifactToolDefinition(def);
        issues.push(...defIssues);
        const name = typeof def?.name === 'string' ? def.name.trim() : '';
        if (name) {
            if (seenNames.has(name)) {
                issues.push({
                    ToolName: name,
                    Code: 'duplicate-tool',
                    Message: `Duplicate artifact tool definition "${name}" in catalog.`,
                });
            } else {
                seenNames.add(name);
            }
        }
    }

    return { Valid: issues.length === 0, Issues: issues };
}

/** Returns `true` only when the trusted runtime agent context is authenticated as Agent Manager (§4.1). */
export function IsTrustedAgentManagerIdentity(
    trustedAgentName: string | null | undefined,
    trustedAgentId: string | null | undefined,
): boolean {
    if (!trustedAgentName || trustedAgentName.trim() !== AGENT_MANAGER_AGENT_NAME) {
        return false;
    }
    if (!trustedAgentId || !NormalizeUUID(trustedAgentId)) {
        return false;
    }
    return UUIDsEqual(trustedAgentId, AGENT_MANAGER_AGENT_ID);
}

/**
 * Pure authorization gate evaluated before issuing agent presence or invoking any tool (§4.1).
 * Fails closed on unknown/unclassified tools, missing runtime context, forged input identity keys,
 * inspect-route mutations, missing permissions, and non-Agent-Manager Workflow writes.
 */
export function AuthorizeArtifactToolInvocation(
    definition: Partial<ClassifiedArtifactToolDefinition> | null | undefined,
    context: ArtifactToolAuthorizationContext,
): ArtifactToolAuthorizationDecision {
    if (!definition) {
        return {
            Allowed: false,
            Code: 'unclassified-tool',
            Reason: 'Tool definition is missing or unclassified; unknown tools fail closed.',
        };
    }

    const validationIssues = ValidateArtifactToolDefinition(definition);
    if (validationIssues.length > 0) {
        return {
            Allowed: false,
            Code: 'invalid-definition',
            Reason: validationIssues.map((i) => i.Message).join(' '),
        };
    }

    if (!context.HasProvider || !context.ActorUserID?.trim() || !context.LeafTypeName?.trim()) {
        return {
            Allowed: false,
            Code: 'missing-context',
            Reason: 'Scoped provider, authenticated actor user ID, and trusted leaf artifact type are required.',
        };
    }

    if (context.RawInputKeys && context.RawInputKeys.length > 0) {
        const forged = context.RawInputKeys.find((k) => FORBIDDEN_INPUT_IDENTITY_KEYS.has(k.trim().toLowerCase()));
        if (forged) {
            return {
                Allowed: false,
                Code: 'forged-identity-input',
                Reason: `Tool arguments may not supply trusted identity/privilege field "${forged}".`,
            };
        }
    }

    const typedDef = definition as ClassifiedArtifactToolDefinition;

    // Inspect route strictly forbids all mutating tools (§4.1).
    if (context.Route === 'inspect' && typedDef.Mutates) {
        return {
            Allowed: false,
            Code: 'inspect-blocks-mutation',
            Reason: `Inspect route cannot execute mutating tool "${typedDef.name}".`,
        };
    }

    if (!context.CanRead) {
        return {
            Allowed: false,
            Code: 'read-denied',
            Reason: 'Actor lacks read permission on the target artifact.',
        };
    }

    const leafNorm = context.LeafTypeName.trim().toLowerCase();
    const isWorkflow = leafNorm === 'workflow';

    switch (typedDef.Permission) {
        case 'read':
            return { Allowed: true, Code: 'allowed', Reason: 'Authorized read tool.' };

        case 'create-draft':
            if (!context.CanCreateDraft) {
                return {
                    Allowed: false,
                    Code: 'create-draft-denied',
                    Reason: 'Actor lacks draft creation permission.',
                };
            }
            if (isWorkflow && context.IsAgentRun && !IsTrustedAgentManagerIdentity(context.TrustedAgentName, context.TrustedAgentID)) {
                return {
                    Allowed: false,
                    Code: 'workflow-requires-agent-manager',
                    Reason: 'Workflow draft creation via agent requires authenticated Agent Manager identity.',
                };
            }
            return { Allowed: true, Code: 'allowed', Reason: 'Authorized draft creation tool.' };

        case 'comment':
            if (!context.CanComment) {
                return {
                    Allowed: false,
                    Code: 'comment-denied',
                    Reason: 'Actor lacks comment thread permission.',
                };
            }
            return { Allowed: true, Code: 'allowed', Reason: 'Authorized comment tool.' };

        case 'resolve-thread':
            if (!context.CanResolveThread) {
                return {
                    Allowed: false,
                    Code: 'resolve-thread-denied',
                    Reason: 'Only the thread author or an editor may resolve comment threads.',
                };
            }
            return { Allowed: true, Code: 'allowed', Reason: 'Authorized thread resolution tool.' };

        case 'propose':
            if (isWorkflow && context.IsAgentRun) {
                if (!context.CanEdit) {
                    return {
                        Allowed: false,
                        Code: 'edit-denied',
                        Reason: 'Workflow visual proposals by an agent require edit permission.',
                    };
                }
                if (!IsTrustedAgentManagerIdentity(context.TrustedAgentName, context.TrustedAgentID)) {
                    return {
                        Allowed: false,
                        Code: 'workflow-requires-agent-manager',
                        Reason: 'Workflow agent proposals require authenticated Agent Manager identity.',
                    };
                }
            } else if (!context.CanPropose && !context.CanEdit) {
                return {
                    Allowed: false,
                    Code: 'propose-denied',
                    Reason: 'Actor lacks proposal or edit permission on this artifact.',
                };
            }
            return { Allowed: true, Code: 'allowed', Reason: 'Authorized suggestion proposal tool.' };

        case 'edit':
            if (!context.CanEdit) {
                return {
                    Allowed: false,
                    Code: 'edit-denied',
                    Reason: 'Actor lacks edit permission on this artifact.',
                };
            }
            if (isWorkflow && context.IsAgentRun && !IsTrustedAgentManagerIdentity(context.TrustedAgentName, context.TrustedAgentID)) {
                return {
                    Allowed: false,
                    Code: 'workflow-requires-agent-manager',
                    Reason: 'Workflow edits by an agent require authenticated Agent Manager identity.',
                };
            }
            return { Allowed: true, Code: 'allowed', Reason: 'Authorized edit tool.' };

        default:
            return {
                Allowed: false,
                Code: 'unclassified-tool',
                Reason: `Unhandled permission discriminator "${String(typedDef.Permission)}".`,
            };
    }
}
