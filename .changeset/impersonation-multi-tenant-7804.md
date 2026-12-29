---
"@memberjunction/core": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/server": patch
"@memberjunction/ng-explorer-core": patch
---

Add three opt-in multi-tenant options to User Impersonation ("View As User...") while keeping all defaults unchanged:

1. **Server-side actor-to-target eligibility policy (`BaseImpersonationTargetPolicy`)**: ClassFactory-registered hook consulted strictly after Layer 3 checks across `MJListImpersonatableUsers`, `MJStartUserImpersonation`, and per-request validation in `context.ts`. Can only narrow, never widen; fails closed with `Denied` audit logging.
2. **Operator RLS ceiling intersection (`scopeMode: 'target' | 'targetWithinActor'`)**: Default `'target'`. When `'targetWithinActor'` (configured globally or tightened per operator via `ResolveScopeMode`), `EntityInfo.GetEffectiveRowFilterWhereClause` intersects target RLS with the operator's own RLS clause (`(<target>) AND (<actor>)`), disables target-only native RLS skips, and isolates cache fingerprints by `(actor, target, scopeMode)`.
3. **Additive blocked entities & private conversation blocking**: `additionalBlockedEntities` unions additively with MJ's built-in forbidden entity list and API-key deny patterns, and `blockUnanchoredConversations` (default `false`) blocks even the target's own unanchored 1:1 `MJ: Conversations` and `MJ: Conversation Details`.
