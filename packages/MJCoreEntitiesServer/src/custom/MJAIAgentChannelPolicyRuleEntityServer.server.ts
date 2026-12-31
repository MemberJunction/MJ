import {
    BaseEntity,
    BaseEntityResult,
    EntityDeleteOptions,
    EntitySaveOptions,
    IMetadataProvider,
    Metadata,
    UserInfo,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    MJAIAgentChannelPolicyRuleEntity,
    MJAIAgentUserPolicyCommunicationChannelEntity,
    MJAIAgentUserPolicyEntity,
} from '@memberjunction/core-entities';
import {
    AgentUserPolicyEngine,
    ValidateChannelPolicyRuleFilter,
} from '@memberjunction/ai-core-plus';
import { IsValidUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';

/**
 * Pure validator for `MJ: AI Agent Channel Policy Rules` JSON payloads (exported for unit tests).
 */
export function ValidateAgentChannelPolicyRulePayloads(input: {
    FilterJSON: string | null | undefined;
    AllowedActionIDsJSON?: string | null;
    AllowedSubAgentIDsJSON?: string | null;
    AllowedSkillIDsJSON?: string | null;
    BoundActionParamsJSON?: string | null;
}): ValidationErrorInfo[] {
    const errors: ValidationErrorInfo[] = [];

    const filterValidation = ValidateChannelPolicyRuleFilter(input.FilterJSON);
    if (!filterValidation.Valid) {
        for (const msg of filterValidation.Errors) {
            errors.push(new ValidationErrorInfo('FilterJSON', msg, input.FilterJSON, ValidationErrorType.Failure));
        }
    }

    const arrayFields: Array<{ name: string; value: string | null | undefined }> = [
        { name: 'AllowedActionIDsJSON', value: input.AllowedActionIDsJSON },
        { name: 'AllowedSubAgentIDsJSON', value: input.AllowedSubAgentIDsJSON },
        { name: 'AllowedSkillIDsJSON', value: input.AllowedSkillIDsJSON },
    ];
    for (const field of arrayFields) {
        if (field.value === null || field.value === undefined || field.value.trim().length === 0) {
            continue;
        }
        try {
            const parsed = JSON.parse(field.value) as unknown;
            if (!Array.isArray(parsed) || !parsed.every((v) => typeof v === 'string' && IsValidUUID(v.trim()))) {
                errors.push(
                    new ValidationErrorInfo(
                        field.name,
                        `${field.name} must be a JSON array of non-empty UUID strings.`,
                        field.value,
                        ValidationErrorType.Failure
                    )
                );
            }
        } catch (err) {
            errors.push(
                new ValidationErrorInfo(
                    field.name,
                    `${field.name} is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
                    field.value,
                    ValidationErrorType.Failure
                )
            );
        }
    }

    if (input.BoundActionParamsJSON && input.BoundActionParamsJSON.trim().length > 0) {
        try {
            const parsed = JSON.parse(input.BoundActionParamsJSON) as unknown;
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                errors.push(
                    new ValidationErrorInfo(
                        'BoundActionParamsJSON',
                        'BoundActionParamsJSON must be a JSON object mapping ActionID to parameter objects.',
                        input.BoundActionParamsJSON,
                        ValidationErrorType.Failure
                    )
                );
            } else {
                for (const [actionId, bindings] of Object.entries(parsed as Record<string, unknown>)) {
                    if (!IsValidUUID(actionId)) {
                        errors.push(
                            new ValidationErrorInfo(
                                'BoundActionParamsJSON',
                                `BoundActionParamsJSON key '${actionId}' must be a valid UUID.`,
                                input.BoundActionParamsJSON,
                                ValidationErrorType.Failure
                            )
                        );
                    }
                    if (!bindings || typeof bindings !== 'object' || Array.isArray(bindings)) {
                        errors.push(
                            new ValidationErrorInfo(
                                'BoundActionParamsJSON',
                                `BoundActionParamsJSON entry for '${actionId}' must be a JSON object.`,
                                input.BoundActionParamsJSON,
                                ValidationErrorType.Failure
                            )
                        );
                    }
                }
            }
        } catch (err) {
            errors.push(
                new ValidationErrorInfo(
                    'BoundActionParamsJSON',
                    `BoundActionParamsJSON is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
                    input.BoundActionParamsJSON,
                    ValidationErrorType.Failure
                )
            );
        }
    }

    return errors;
}

/**
 * Server-side governance guard for `MJ: AI Agent Channel Policy Rules`.
 *
 * Security invariants:
 * 1. Executing AI agents (`AgentUserPolicyEngine.Instance.GetActiveExecutingAgentID()`) can NEVER
 *    create, modify, or delete channel policy rules (prevents self-widening).
 * 2. Non-Owner users may only manage rules under communication channels belonging to their own
 *    `MJ: AI Agent User Policies` row (checking BOTH old and new parent channel IDs on update).
 * 3. Every saved rule MUST pass {@link ValidateAgentChannelPolicyRulePayloads} (non-empty allowlisted
 *    `CompositeFilter` JSON, valid UUID allowlist arrays, valid `BoundActionParamsJSON`).
 */
@RegisterClass(BaseEntity, 'MJ: AI Agent Channel Policy Rules')
export class MJAIAgentChannelPolicyRuleEntityServer extends MJAIAgentChannelPolicyRuleEntity {
    public override Validate(): ValidationResult {
        const result = super.Validate();
        const payloadErrors = ValidateAgentChannelPolicyRulePayloads({
            FilterJSON: this.FilterJSON,
            AllowedActionIDsJSON: this.AllowedActionIDsJSON,
            AllowedSubAgentIDsJSON: this.AllowedSubAgentIDsJSON,
            AllowedSkillIDsJSON: this.AllowedSkillIDsJSON,
            BoundActionParamsJSON: this.BoundActionParamsJSON,
        });
        if (payloadErrors.length > 0) {
            result.Success = false;
            result.Errors.push(...payloadErrors);
        }
        return result;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (!options?.ReplayOnly) {
            const provider =
                (this.ProviderToUse as unknown as IMetadataProvider | null) ?? Metadata.Provider;
            const contextUser = this.ContextCurrentUser ?? provider?.CurrentUser ?? null;
            const isSystem = WellKnownUserSource.Instance.IsSystemUser(contextUser);
            const isOwnerType = contextUser?.Type?.trim().toLowerCase() === 'owner';

            // 1. Executing AI agents can NEVER create or modify channel policy rules.
            const activeAgentId = AgentUserPolicyEngine.Instance.GetActiveExecutingAgentID();
            if (activeAgentId && !isSystem) {
                this.recordDenied(
                    this.IsSaved ? 'update' : 'create',
                    `Executing agent '${activeAgentId}' cannot create or modify MJ: AI Agent Channel Policy Rules without explicit human approval.`
                );
                return false;
            }

            // 2. Validate strict allowlisted FilterJSON and capability JSON payloads.
            const payloadErrors = ValidateAgentChannelPolicyRulePayloads({
                FilterJSON: this.FilterJSON,
                AllowedActionIDsJSON: this.AllowedActionIDsJSON,
                AllowedSubAgentIDsJSON: this.AllowedSubAgentIDsJSON,
                AllowedSkillIDsJSON: this.AllowedSkillIDsJSON,
                BoundActionParamsJSON: this.BoundActionParamsJSON,
            });
            if (payloadErrors.length > 0) {
                const res = new BaseEntityResult(false, payloadErrors.map((e) => e.Message).join('; '), this.IsSaved ? 'update' : 'create');
                res.Errors = payloadErrors;
                this.RegisterResultHistoryEntry(res);
                return false;
            }

            // 3. Enforce parent policy ownership for non-System, non-Owner users (check BOTH old and new parent channel).
            if (!isSystem && !isOwnerType) {
                const channelIdsToCheck = new Set<string>();
                if (this.AgentUserPolicyCommunicationChannelID) {
                    channelIdsToCheck.add(this.AgentUserPolicyCommunicationChannelID);
                }
                const oldChannelId = this.GetFieldByName?.('AgentUserPolicyCommunicationChannelID')?.OldValue as string | null | undefined;
                if (this.IsSaved && oldChannelId) {
                    channelIdsToCheck.add(oldChannelId);
                }
                for (const channelId of channelIdsToCheck) {
                    const owned = await this.verifyChannelOwnership(provider, contextUser, channelId);
                    if (!owned) {
                        this.recordDenied(
                            this.IsSaved ? 'update' : 'create',
                            `User '${contextUser?.ID ?? 'unknown'}' is not authorized to modify channel policy rules for channel '${channelId}'.`
                        );
                        return false;
                    }
                }
            }
        }
        return super.Save(options);
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        if (!options?.ReplayOnly) {
            const provider =
                (this.ProviderToUse as unknown as IMetadataProvider | null) ?? Metadata.Provider;
            const contextUser = this.ContextCurrentUser ?? provider?.CurrentUser ?? null;
            const isSystem = WellKnownUserSource.Instance.IsSystemUser(contextUser);
            const isOwnerType = contextUser?.Type?.trim().toLowerCase() === 'owner';

            const activeAgentId = AgentUserPolicyEngine.Instance.GetActiveExecutingAgentID();
            if (activeAgentId && !isSystem) {
                this.recordDenied(
                    'delete',
                    `Executing agent '${activeAgentId}' cannot delete MJ: AI Agent Channel Policy Rules.`
                );
                return false;
            }

            if (!isSystem && !isOwnerType) {
                const channelId =
                    (this.GetFieldByName?.('AgentUserPolicyCommunicationChannelID')?.OldValue as string | null | undefined) ??
                    this.AgentUserPolicyCommunicationChannelID;
                const owned = channelId ? await this.verifyChannelOwnership(provider, contextUser, channelId) : false;
                if (!owned) {
                    this.recordDenied(
                        'delete',
                        `User '${contextUser?.ID ?? 'unknown'}' is not authorized to delete channel policy rules for channel '${channelId ?? 'unknown'}'.`
                    );
                    return false;
                }
            }
        }
        return super.Delete(options);
    }

    private async verifyChannelOwnership(
        provider: IMetadataProvider | null,
        contextUser: UserInfo | null,
        channelId: string
    ): Promise<boolean> {
        if (!provider || !contextUser?.ID) {
            return false;
        }
        try {
            const channel = await provider.GetEntityObject<MJAIAgentUserPolicyCommunicationChannelEntity>(
                'MJ: AI Agent User Policy Communication Channels',
                contextUser
            );
            if (!(await channel.Load(channelId)) || !channel.AgentUserPolicyID) {
                return false;
            }
            const policy = await provider.GetEntityObject<MJAIAgentUserPolicyEntity>(
                'MJ: AI Agent User Policies',
                contextUser
            );
            if (!(await policy.Load(channel.AgentUserPolicyID)) || !policy.UserID) {
                return false;
            }
            return UUIDsEqual(policy.UserID, contextUser.ID);
        } catch {
            return false;
        }
    }

    private recordDenied(type: 'create' | 'update' | 'delete', message: string): void {
        const err = new ValidationErrorInfo('AgentUserPolicyCommunicationChannelID', message, this.ID, ValidationErrorType.Failure);
        const res = new BaseEntityResult(false, message, type);
        res.Errors = [err];
        this.RegisterResultHistoryEntry(res);
    }
}
