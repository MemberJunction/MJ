import { AsyncLocalStorage } from 'node:async_hooks';
import {
    BaseEntity,
    EntitySaveOptions,
    IMetadataProvider,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
} from '@memberjunction/core';
import { IsPlainObject, RegisterClass, UUIDsEqual, UUIDSet } from '@memberjunction/global';
import { MJAIAgentEntity, MJAIAgentUserPolicyEntity, MJConversationEntity } from '@memberjunction/core-entities';
import { IsMetadataProvider } from './MJAIAgentEntityServer.server';
import {
    AgentPolicyBaselineSnapshot,
    AgentUserPolicyEngine,
    ApplyDefaultAgentUserPolicyValues,
    MAX_AGENT_INHERITANCE_DEPTH,
    ResolveAgentUserPolicySettingsSchemaFromChain,
    ValidateAgentUserPolicySettingsRawJson,
    ValidateAgentUserPolicySettingsUpdate,
    type AgentUserPolicySettingsSchema,
} from '@memberjunction/ai-core-plus';
import { AIEngineBase } from '@memberjunction/ai-engine-base';

AgentUserPolicyEngine.Instance.RegisterExecutingAgentContextStore(new AsyncLocalStorage<string>());

/**
 * Server-side `MJ: AI Agent User Policies` entity: a user's agent policy is private to that user.
 *
 * 1. **Ownership** — a non-Owner-type context user may only save the policy whose `UserID` is
 *    their own, compared against the PRE-save owner so reassigning `UserID` cannot bypass it.
 *    Owner-type users (administrators, the scheduler's system user) are exempt.
 * 2. **Owner attribution** — first save defaults `UserID` to the context user when unset.
 * 3. **Agent self-modification, template-to-child onboarding & non-widening**:
 *    - When a save executes inside an agent turn (`ExecutingAgentID` or
 *      `AgentUserPolicyEngine.Instance.GetActiveExecutingAgentID()`), the executing agent may modify:
 *      (a) its own policy (`AgentID === activeAgentId`), OR
 *      (b) a newly minted / owned derived child instance's policy when `activeAgentId` is an ancestor
 *          in `this.AgentID`'s `BaseAgentID` inheritance chain AND `derivedAgent.OwnerUserID === ContextCurrentUser.ID`
 *          (enabling Grok-Bot template onboarding to initialize *Pepper*'s policy atomically!).
 *    - In both cases, `DetectAgentPolicyWidening` enforces that privileges can NEVER widen beyond
 *      either the pre-save baseline or any ancestor template policy ceiling!
 */
@RegisterClass(BaseEntity, 'MJ: AI Agent User Policies')
export class MJAIAgentUserPolicyEntityServer extends MJAIAgentUserPolicyEntity {
    public override get EnforceSyncValidateOnTransactionVariable(): boolean {
        return true;
    }

    /**
     * Optional explicit executing-agent ID set by callers running on behalf of an agent.
     * When unset, falls back to `AgentUserPolicyEngine.Instance.GetActiveExecutingAgentID()`.
     */
    public ExecutingAgentID: string | null = null;

    public override get DefaultSkipAsyncValidation(): boolean {
        return false;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (!this.IsSaved) {
            if (!this.UserID && this.ContextCurrentUser) {
                this.UserID = this.ContextCurrentUser.ID;
            }
            const agentSchema = await this.resolveAgentPolicySettingsSchemaAsync();
            ApplyDefaultAgentUserPolicyValues(this, { agentSchema });
        }
        return super.Save(options);
    }

    public override Validate(): ValidationResult {
        const result = super.Validate();
        this.validateOwnership(result);
        this.validateSettingsAgainstSchema(result, this.resolveCachedAgentPolicySettingsSchema());
        this.validateAgentContextNonWideningSync(result);
        result.Success = result.Success && result.Errors.length === 0;
        return result;
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        const result = await super.ValidateAsync();
        this.validateOwnership(result);
        if (this.shouldValidateSettings()) {
            const schema = await this.resolveAgentPolicySettingsSchemaAsync();
            this.validateSettingsAgainstSchema(result, schema);
        }
        await this.validateHomeConversationAsync(result);
        await this.validateAgentContextNonWideningAsync(result);
        result.Success = result.Success && result.Errors.length === 0;
        return result;
    }

    private shouldValidateSettings(): boolean {
        if (!this.IsSaved) {
            return true;
        }
        const settingsField = this.GetFieldByName('Settings');
        return !settingsField || settingsField.Dirty === true;
    }

    private resolveCachedAgentPolicySettingsSchema(): AgentUserPolicySettingsSchema | null {
        if (!this.AgentID) {
            return null;
        }
        try {
            const engine = AIEngineBase.Instance;
            if (typeof engine.GetEffectiveAgentUserPolicySettingsSchema === 'function') {
                return engine.GetEffectiveAgentUserPolicySettingsSchema(this.AgentID);
            }
        } catch {
            // Safe fallback when AIEngineBase is not bootstrapped in unit test harnesses
        }
        return null;
    }

    /**
     * Resolves the effective `UserPolicySettingsSchema` for `this.AgentID`, checking cached
     * `AIEngineBase` first and falling back to loading the agent chain from `this.ProviderToUse`
     * when running in a cold/standalone server process where `AIEngineBase` is not loaded yet.
     */
    private async resolveAgentPolicySettingsSchemaAsync(): Promise<AgentUserPolicySettingsSchema | null> {
        const cached = this.resolveCachedAgentPolicySettingsSchema();
        if (cached) {
            return cached;
        }
        if (!this.AgentID || !IsMetadataProvider(this.ProviderToUse)) {
            return null;
        }
        const md = this.ProviderToUse;
        const chainFromLeaf: MJAIAgentEntity[] = [];
        const visited = new UUIDSet();
        let currentId: string | null = this.AgentID;
        let hops = 0;

        while (currentId && hops <= MAX_AGENT_INHERITANCE_DEPTH) {
            if (visited.Has(currentId)) {
                break;
            }
            visited.Add(currentId);
            const agent = await md.GetEntityObject<MJAIAgentEntity>('MJ: AI Agents', this.ContextCurrentUser);
            if (!(await agent.Load(currentId))) {
                break;
            }
            chainFromLeaf.push(agent);
            currentId = agent.BaseAgentID ?? agent.ParentID ?? null;
            hops++;
        }

        if (chainFromLeaf.length === 0) {
            return null;
        }
        return ResolveAgentUserPolicySettingsSchemaFromChain(chainFromLeaf.reverse());
    }

    private pushUniqueValidationError(result: ValidationResult, error: ValidationErrorInfo): void {
        const exists = result.Errors.some(
            (existing) => existing.Source === error.Source && existing.Message === error.Message
        );
        if (!exists) {
            result.Errors.push(error);
        }
    }

    private validateSettingsAgainstSchema(
        result: ValidationResult,
        schema: AgentUserPolicySettingsSchema | null
    ): void {
        // Schema evolution safety: on existing saved records, skip Settings validation when Settings
        // was not modified so future schema renames/removals never block saving unrelated columns.
        if (!this.shouldValidateSettings()) {
            return;
        }

        const rawSettings = this.Settings;
        const hasRawSettings = rawSettings !== null && rawSettings !== undefined && rawSettings.trim().length > 0;

        // Always validate Settings JSON hygiene (even when no UserPolicySettingsSchema is declared).
        let parsedBag: Record<string, unknown> | null = null;
        if (hasRawSettings) {
            const rawValidation = ValidateAgentUserPolicySettingsRawJson(rawSettings);
            if (!rawValidation.Valid) {
                for (const err of rawValidation.Errors) {
                    this.pushUniqueValidationError(
                        result,
                        new ValidationErrorInfo(
                            'Settings',
                            err.Key && err.Key !== 'UserPolicySettings'
                                ? `Settings.UserPolicySettings.${err.Key}: ${err.Message}`
                                : err.Message,
                            rawSettings,
                            ValidationErrorType.Failure
                        )
                    );
                }
                return;
            }
            parsedBag = rawValidation.Bag;
        }

        if (!schema || schema.settings.length === 0) {
            return;
        }

        const userPolicySettingsObj =
            parsedBag && IsPlainObject(parsedBag.UserPolicySettings)
                ? (parsedBag.UserPolicySettings as Record<string, unknown>)
                : null;

        // If Settings is completely empty on a record, only run schema validation if the schema
        // declares required settings without defaults (or if UserPolicySettings was explicitly provided).
        const hasRequiredWithoutDefault = schema.settings.some(
            (def) =>
                def.required === true &&
                (def.defaultValue === undefined ||
                    def.defaultValue === null ||
                    (def.type === 'string' && typeof def.defaultValue === 'string' && def.defaultValue.trim().length === 0))
        );
        if (!userPolicySettingsObj && !hasRequiredWithoutDefault) {
            return;
        }

        const validation = ValidateAgentUserPolicySettingsUpdate(schema, userPolicySettingsObj ?? {});
        if (!validation.Valid) {
            for (const err of validation.Errors) {
                this.pushUniqueValidationError(
                    result,
                    new ValidationErrorInfo(
                        'Settings',
                        err.Key ? `Settings.UserPolicySettings.${err.Key}: ${err.Message}` : err.Message,
                        rawSettings,
                        ValidationErrorType.Failure
                    )
                );
            }
        }
    }

    /**
     * Ensures `HomeConversationID`, when set or changed, points to an existing, non-archived
     * `MJ: Conversations` record owned by this policy's user. Prevents pointing a user's
     * home thread at another user's conversation or an archived/missing thread.
     */
    private async validateHomeConversationAsync(result: ValidationResult): Promise<void> {
        const homeConversationId = this.HomeConversationID?.trim() || null;
        if (!homeConversationId) {
            return;
        }
        const homeField = this.GetFieldByName('HomeConversationID');
        const isUnchangedOnExistingRow = this.IsSaved && homeField && !homeField.Dirty;
        if (isUnchangedOnExistingRow) {
            return;
        }
        if (!IsMetadataProvider(this.ProviderToUse)) {
            return;
        }
        const effectiveOwnerId = this.UserID ?? this.ContextCurrentUser?.ID;
        if (!effectiveOwnerId) {
            return;
        }
        const conversation = await this.ProviderToUse.GetEntityObject<MJConversationEntity>(
            'MJ: Conversations',
            this.ContextCurrentUser
        );
        const loaded = await conversation.Load(homeConversationId);
        if (!loaded) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'HomeConversationID',
                    `Primary conversation "${homeConversationId}" was not found or is not accessible.`,
                    this.HomeConversationID,
                    ValidationErrorType.Failure
                )
            );
            return;
        }
        if (!conversation.UserID || !UUIDsEqual(conversation.UserID, effectiveOwnerId)) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'HomeConversationID',
                    'Primary conversation must belong to the policy owner.',
                    this.HomeConversationID,
                    ValidationErrorType.Failure
                )
            );
            return;
        }
        if (conversation.IsArchived) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'HomeConversationID',
                    'An archived conversation cannot be set as a primary conversation.',
                    this.HomeConversationID,
                    ValidationErrorType.Failure
                )
            );
        }
    }

    private validateOwnership(result: ValidationResult): void {
        const user = this.ContextCurrentUser;
        if (!user || user.Type?.trim().toLowerCase() === 'owner') {
            return;
        }
        const preSaveOwnerId = (this.GetFieldByName('UserID')?.OldValue as string | null | undefined) ?? this.UserID;
        if (preSaveOwnerId && !UUIDsEqual(preSaveOwnerId, user.ID)) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'UserID',
                    'An agent policy is private to its user — you can only modify your own policy.',
                    this.UserID,
                    ValidationErrorType.Failure
                )
            );
        }
    }

    /**
     * Checks cached `AIEngineBase` metadata synchronously to see whether `activeAgentId` is a
     * `BaseAgentID` ancestor of `targetAgentId` and `targetAgentId` is owned by `ownerUserId`.
     */
    private findCachedAncestorChainForDerivedChild(
        targetAgentId: string,
        activeAgentId: string,
        ownerUserId: string | null | undefined
    ): string[] | null {
        if (!targetAgentId || !activeAgentId || !ownerUserId) {
            return null;
        }
        const agents = AIEngineBase.Instance.ReadableAgents;
        if (!agents || agents.length === 0) {
            return null;
        }
        const chain = AIEngineBase.Instance.GetAgentInheritanceChain(targetAgentId);
        if (chain.length < 2) {
            return null;
        }
        const leaf = chain[chain.length - 1];
        if (!leaf.BaseAgentID || !UUIDsEqual(leaf.OwnerUserID, ownerUserId)) {
            return null;
        }
        const ancestors = chain.slice(0, -1);
        const isAncestor = ancestors.some((a) => UUIDsEqual(a.ID, activeAgentId));
        return isAncestor ? ancestors.map((a) => a.ID) : null;
    }

    /**
     * Database fallback used in `ValidateAsync` when a brand-new derived agent was just saved in
     * the same turn before `AIEngineBase` refreshed its cache.
     */
    private async resolveAncestorChainForDerivedChildFromDB(
        targetAgentId: string,
        activeAgentId: string,
        ownerUserId: string | null | undefined
    ): Promise<string[] | null> {
        const cached = this.findCachedAncestorChainForDerivedChild(targetAgentId, activeAgentId, ownerUserId);
        if (cached) {
            return cached;
        }
        if (!targetAgentId || !activeAgentId || !ownerUserId || !IsMetadataProvider(this.ProviderToUse)) {
            return null;
        }
        const md = this.ProviderToUse;

        const leaf = await md.GetEntityObject<MJAIAgentEntity>('MJ: AI Agents', this.ContextCurrentUser);
        if (!(await leaf.Load(targetAgentId))) {
            return null;
        }
        if (!leaf.BaseAgentID || !UUIDsEqual(leaf.OwnerUserID, ownerUserId)) {
            return null;
        }

        const ancestorIdsFromParent: string[] = [];
        const visited = new UUIDSet([leaf.ID]);
        let currentBaseId: string | null = leaf.BaseAgentID;
        let hops = 0;

        while (currentBaseId && hops < MAX_AGENT_INHERITANCE_DEPTH) {
            if (visited.Has(currentBaseId)) {
                break;
            }
            visited.Add(currentBaseId);
            ancestorIdsFromParent.push(currentBaseId);
            const anc = await md.GetEntityObject<MJAIAgentEntity>('MJ: AI Agents', this.ContextCurrentUser);
            if (!(await anc.Load(currentBaseId))) {
                break;
            }
            currentBaseId = anc.BaseAgentID;
            hops++;
        }

        const ancestorsRootToParent = ancestorIdsFromParent.reverse();
        const isAncestor = ancestorsRootToParent.some((id) => UUIDsEqual(id, activeAgentId));
        return isAncestor ? ancestorsRootToParent : null;
    }

    private validateAgentContextNonWideningSync(result: ValidationResult): void {
        const activeAgentId =
            this.ExecutingAgentID ?? AgentUserPolicyEngine.Instance.GetActiveExecutingAgentID();
        if (!activeAgentId) {
            return;
        }

        const preSaveAgentId =
            (this.GetFieldByName('AgentID')?.OldValue as string | null | undefined) ?? this.AgentID;
        const isSelfMatch =
            (!preSaveAgentId || UUIDsEqual(preSaveAgentId, activeAgentId)) &&
            (!this.AgentID || UUIDsEqual(this.AgentID, activeAgentId));

        let ancestorIds: string[] | null = null;
        if (!isSelfMatch) {
            const ownerId = this.ContextCurrentUser?.ID ?? this.UserID;
            const targetId = this.AgentID ?? preSaveAgentId;
            if (targetId && (!preSaveAgentId || UUIDsEqual(preSaveAgentId, targetId))) {
                ancestorIds = this.findCachedAncestorChainForDerivedChild(targetId, activeAgentId, ownerId);
            }
            if (!ancestorIds) {
                result.Errors.push(
                    new ValidationErrorInfo(
                        'AgentID',
                        `An executing agent (${activeAgentId}) can only create or modify its own user policy (or initialize a derived instance it prototypes), not a sibling agent's policy.`,
                        this.AgentID,
                        ValidationErrorType.Failure
                    )
                );
                return;
            }
        }

        const engine = AgentUserPolicyEngine.Instance;
        const baseline = this.resolveSyncWideningBaseline(ancestorIds);
        const violations = engine.DetectAgentPolicyWidening(baseline, this);
        for (const violation of violations) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'EntityAccessRules',
                    `Agent policy self-modification cannot widen privileges without human approval: ${violation}`,
                    null,
                    ValidationErrorType.Failure
                )
            );
        }
    }

    private async validateAgentContextNonWideningAsync(result: ValidationResult): Promise<void> {
        const activeAgentId =
            this.ExecutingAgentID ?? AgentUserPolicyEngine.Instance.GetActiveExecutingAgentID();
        if (!activeAgentId) {
            return;
        }

        const preSaveAgentId =
            (this.GetFieldByName('AgentID')?.OldValue as string | null | undefined) ?? this.AgentID;
        const isSelfMatch =
            (!preSaveAgentId || UUIDsEqual(preSaveAgentId, activeAgentId)) &&
            (!this.AgentID || UUIDsEqual(this.AgentID, activeAgentId));

        let ancestorIds: string[] | null = null;
        if (!isSelfMatch) {
            const ownerId = this.ContextCurrentUser?.ID ?? this.UserID;
            const targetId = this.AgentID ?? preSaveAgentId;
            if (targetId && (!preSaveAgentId || UUIDsEqual(preSaveAgentId, targetId))) {
                ancestorIds = await this.resolveAncestorChainForDerivedChildFromDB(
                    targetId,
                    activeAgentId,
                    ownerId
                );
            }
            if (!ancestorIds) {
                result.Errors.push(
                    new ValidationErrorInfo(
                        'AgentID',
                        `An executing agent (${activeAgentId}) can only create or modify its own user policy (or initialize a derived instance it prototypes), not a sibling agent's policy.`,
                        this.AgentID,
                        ValidationErrorType.Failure
                    )
                );
                return;
            }
        }

        const engine = AgentUserPolicyEngine.Instance;
        let baseline: AgentPolicyBaselineSnapshot | null = this.IsSaved
            ? engine.SnapshotPolicyFromOldValues(this)
            : null;

        // Also clamp against any active ancestor template policy ceiling!
        const effectiveUserId = this.UserID ?? this.ContextCurrentUser?.ID;
        const chainToCheck =
            ancestorIds ??
            (this.AgentID
                ? AIEngineBase.Instance.GetAgentInheritanceChain(this.AgentID)
                      .slice(0, -1)
                      .map((a) => a.ID)
                : []);
        if (chainToCheck.length > 0 && effectiveUserId && this.ContextCurrentUser) {
            const provider = IsMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : undefined;
            const ancestorEffective = await engine.GetEffectivePolicyForAgentChain(
                chainToCheck,
                effectiveUserId,
                this.ContextCurrentUser,
                provider ? { provider } : undefined
            );
            if (ancestorEffective) {
                const ancestorSnapshot = engine.SnapshotPolicy(ancestorEffective);
                const ancestorViolations = engine.DetectAgentPolicyWidening(ancestorSnapshot, this);
                for (const violation of ancestorViolations) {
                    result.Errors.push(
                        new ValidationErrorInfo(
                            'EntityAccessRules',
                            `Derived agent policy cannot widen beyond ancestor template policy ceiling: ${violation}`,
                            null,
                            ValidationErrorType.Failure
                        )
                    );
                }
            }
        }

        const violations = engine.DetectAgentPolicyWidening(baseline, this);
        for (const violation of violations) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'EntityAccessRules',
                    `Agent policy self-modification cannot widen privileges without human approval: ${violation}`,
                    null,
                    ValidationErrorType.Failure
                )
            );
        }
    }

    private resolveSyncWideningBaseline(
        ancestorIds: string[] | null
    ): AgentPolicyBaselineSnapshot | null {
        const engine = AgentUserPolicyEngine.Instance;
        const ownBaseline = this.IsSaved ? engine.SnapshotPolicyFromOldValues(this) : null;
        if (ownBaseline) {
            return ownBaseline;
        }
        const effectiveUserId = this.UserID ?? this.ContextCurrentUser?.ID;
        if (ancestorIds && ancestorIds.length > 0 && effectiveUserId) {
            const cachedAncestor = engine.GetCachedEffectivePolicyForAgentChain(
                ancestorIds,
                effectiveUserId
            );
            if (cachedAncestor) {
                return engine.SnapshotPolicy(cachedAncestor);
            }
        }
        return null;
    }
}
