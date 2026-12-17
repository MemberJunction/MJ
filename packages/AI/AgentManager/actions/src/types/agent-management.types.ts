import { ActionResultSimple } from "@memberjunction/actions-base";
import { MJAIAgentEntityExtended } from "@memberjunction/ai-core-plus";
import { MJAIAgentTypeEntity } from "@memberjunction/core-entities";

/**
 * Result type for parameter extraction operations
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ParameterResult<T> {
    value?: T;
    error?: ActionResultSimple;
}

/**
 * Result type for entity loading operations
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface EntityLoadResult<T> {
    entity?: T;
    error?: ActionResultSimple;
}

/**
 * Result type for agent loading operations
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface AgentLoadResult extends EntityLoadResult<MJAIAgentEntityExtended> {
    agent?: MJAIAgentEntityExtended;
}

/**
 * Result type for agent type validation operations
 */
export interface AgentTypeValidationResult extends EntityLoadResult<MJAIAgentTypeEntity> {
    type?: MJAIAgentTypeEntity;
}

/**
 * Result type for prompt creation operations
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface PromptCreationResult {
    success: boolean;
    promptId?: string;
    error?: string;
}

/**
 * Generic object parameter type with string keys
 */
export type ObjectParameter = Record<string, unknown>;