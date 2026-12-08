/**
 * Structured settings bag stored in `MJ: AI Agent User Policies.Settings`.
 *
 * **Single source of truth**: this file is canonical for both CodeGen (`MJCoreEntities`) and
 * `@memberjunction/ai-core-plus`, which auto-copies it into
 * `packages/AI/CorePlus/src/JSONType-interfaces/` during `prebuild`
 * (`npm run sync:json-types`). Do not maintain separate physical copies.
 */
export interface IAgentUserPolicySettings {
    /**
     * Agent-specific user policy values shaped by the base agent's
     * `AIAgent.Configuration.UserPolicySettingsSchema`.
     */
    UserPolicySettings?: Record<string, boolean | number | string | null>;
}
