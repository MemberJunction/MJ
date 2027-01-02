import {
    BaseEntity,
    BaseEntityResult,
    EntityDeleteOptions,
    EntitySaveOptions,
    IEntityDataProvider,
    IMetadataProvider,
    LogError,
    RunView,
    RunViewParams,
    UserInfo,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
    WellKnownUserSource,
} from '@memberjunction/core';
import { MJAgentChannelParticipantEntity } from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, IsValidUUID, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { IsSetByTransactionVariable } from './anonymousOwnershipKeyGuard';
import { MarkInternalConversationSecurityQuery } from './ConversationReadSecurityHook';

/** Fields on `MJ: Agent Channel Participants` that non-owner callers may not target with `'Use'` transaction variables. */
const PARTICIPANT_TX_VAR_GUARDED_FIELDS = ['ID', 'AgentChannelID', 'UserID', 'Role', 'AgentID'] as const;

interface ParentConversationRow {
    readonly ID: string;
    readonly UserID?: string | null;
    readonly __mj_DeletedAt?: Date | string | null;
}

interface ParentAgentChannelRow {
    readonly ID: string;
    readonly __mj_DeletedAt?: Date | string | null;
}

interface ExistingParticipantRow {
    readonly ID: string;
    readonly Role?: MJAgentChannelParticipantEntity['Role'] | null;
    readonly AgentChannelID?: string | null;
    readonly UserID?: string | null;
}

interface ChannelAuthContext {
    readonly ExistsAndActive: boolean;
    readonly IsChannelOwner: boolean;
    readonly IsChannelInitiator: boolean;
    readonly ErrorMessage?: string;
}

function isMetadataProvider(
    provider: IEntityDataProvider | null | undefined
): provider is IEntityDataProvider & IMetadataProvider {
    return Boolean(provider && 'ProviderType' in provider);
}

function isSystemOrOwnerUser(user: UserInfo | null | undefined): boolean {
    if (!user) {
        return false;
    }
    const systemUserId = UserCache.Instance.GetSystemUser()?.ID;
    if (
        (systemUserId && UUIDsEqual(user.ID, systemUserId)) ||
        WellKnownUserSource.Instance.IsSystemUser(user)
    ) {
        return true;
    }
    return user.Type?.trim().toLowerCase() === 'owner';
}

function readOldOrCurrentUuidField(
    entity: MJAgentChannelParticipantEntity,
    fieldName: 'AgentChannelID' | 'UserID'
): { OldValue: string | null; CurrentValue: string | null; Changed: boolean } {
    const rawCurrent = entity[fieldName];
    const currentValue = typeof rawCurrent === 'string' && rawCurrent.trim().length > 0 ? rawCurrent.trim() : null;
    const field = typeof entity.GetFieldByName === 'function' ? entity.GetFieldByName(fieldName) : null;
    const rawOld = field?.OldValue;
    const oldValue = typeof rawOld === 'string' && rawOld.trim().length > 0 ? rawOld.trim() : null;

    if (!entity.IsSaved) {
        return { OldValue: null, CurrentValue: currentValue, Changed: false };
    }
    const dirty = Boolean(field?.Dirty);
    const sameUuid =
        oldValue !== null &&
        currentValue !== null &&
        IsValidUUID(oldValue) &&
        IsValidUUID(currentValue) &&
        UUIDsEqual(oldValue, currentValue);
    const changed = dirty && !sameUuid && oldValue !== currentValue;
    return { OldValue: oldValue ?? currentValue, CurrentValue: currentValue, Changed: changed };
}

/**
 * Server-side security entity for `MJ: Agent Channel Participants` (`F-01` / `H2`).
 *
 * Security invariants:
 * 1. Prevents self-enrollment into arbitrary private Agent Channels: only the parent
 *    `MJ: Conversations` owner (`conv.UserID === contextUser.ID`), an existing participant
 *    with `Role === 'Initiator'`, or System/Owner may add participants to a non-deleted channel.
 * 2. Blocks `'Use'` transaction variables targeting `ID`, `AgentChannelID`, `UserID`, or `Role`
 *    for non-system, non-owner callers, and refuses immutable identity mutations (`AgentChannelID`
 *    or `UserID`) on existing rows.
 * 3. Prevents non-owner/non-initiator participants from escalating `Role` or mutating other
 *    participants' rows while still allowing a participant to update their own read cursor
 *    (`LastSeenDetailID`).
 * 4. On `Delete()`, allows only the participant themselves, the channel owner, an existing
 *    `Initiator`, or System/Owner on a non-deleted channel.
 */
@RegisterClass(BaseEntity, 'MJ: Agent Channel Participants')
export class MJAgentChannelParticipantEntityServer extends MJAgentChannelParticipantEntity {
    private _authorizedInSave = false;

    public override get EnforceSyncValidateOnTransactionVariable(): boolean {
        return true;
    }

    public override get DefaultSkipAsyncValidation(): boolean {
        return false;
    }

    public override Validate(): ValidationResult {
        const result = super.Validate();
        const actor = this.ContextCurrentUser;
        if (!isSystemOrOwnerUser(actor)) {
            if (IsSetByTransactionVariable(this, PARTICIPANT_TX_VAR_GUARDED_FIELDS)) {
                result.Errors.push(
                    new ValidationErrorInfo(
                        'AgentChannelID',
                        'Transaction variables cannot target AgentChannelID, UserID, Role, AgentID, or ID on MJ: Agent Channel Participants.',
                        this.AgentChannelID ?? null,
                        ValidationErrorType.Failure
                    )
                );
                result.Success = false;
            }
            if (this.IsSaved) {
                const channelField = readOldOrCurrentUuidField(this, 'AgentChannelID');
                const userField = readOldOrCurrentUuidField(this, 'UserID');
                if (channelField.Changed || userField.Changed) {
                    result.Errors.push(
                        new ValidationErrorInfo(
                            channelField.Changed ? 'AgentChannelID' : 'UserID',
                            'AgentChannelID and UserID are immutable on an existing Agent Channel participant.',
                            channelField.Changed ? this.AgentChannelID : this.UserID,
                            ValidationErrorType.Failure
                        )
                    );
                    result.Success = false;
                }
            }
        }
        return result;
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        const result = await super.ValidateAsync();
        if (!result.Success || this._authorizedInSave) {
            return result;
        }
        const refusal = await this.evaluateSaveAuthorization();
        if (refusal) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'AgentChannelID',
                    refusal,
                    this.AgentChannelID ?? null,
                    ValidationErrorType.Failure
                )
            );
            result.Success = false;
        }
        return result;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const opType: 'create' | 'update' = this.IsSaved ? 'update' : 'create';
        const refusal = await this.evaluateSaveAuthorization();
        if (refusal) {
            return this.recordDenied(opType, refusal);
        }

        this._authorizedInSave = true;
        try {
            return await super.Save(options);
        } finally {
            this._authorizedInSave = false;
        }
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const refusal = await this.evaluateDeleteAuthorization();
        if (refusal) {
            return this.recordDenied('delete', refusal);
        }
        return super.Delete(options);
    }

    private async evaluateSaveAuthorization(): Promise<string | null> {
        const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : null;
        if (provider?.ProviderType !== 'Database') {
            return null;
        }
        const actor = this.ContextCurrentUser;
        if (isSystemOrOwnerUser(actor)) {
            return null;
        }
        if (!actor?.ID || actor.IsMagicLinkAnonymous) {
            return 'Authenticated non-anonymous user context is required to manage Agent Channel participants.';
        }
        if (IsSetByTransactionVariable(this, PARTICIPANT_TX_VAR_GUARDED_FIELDS)) {
            return 'Transaction variables cannot target AgentChannelID, UserID, Role, AgentID, or ID on MJ: Agent Channel Participants.';
        }

        const channelState = readOldOrCurrentUuidField(this, 'AgentChannelID');
        const userState = readOldOrCurrentUuidField(this, 'UserID');
        if (this.IsSaved && (channelState.Changed || userState.Changed)) {
            return 'AgentChannelID and UserID are immutable on an existing Agent Channel participant.';
        }

        const channelId = channelState.OldValue ?? channelState.CurrentValue;
        if (!channelId || !IsValidUUID(channelId)) {
            return 'A valid AgentChannelID is required.';
        }

        const channelAuth = await this.loadChannelAuthorizationContext(provider, actor, channelId);
        if (!channelAuth.ExistsAndActive) {
            return channelAuth.ErrorMessage ?? 'Cannot add or modify participants on a missing or deleted Agent Channel.';
        }

        if (!this.IsSaved) {
            if (!channelAuth.IsChannelOwner && !channelAuth.IsChannelInitiator) {
                return 'Only the Agent Channel owner or an existing Initiator can add participants to this channel.';
            }
            return null;
        }

        if (channelAuth.IsChannelOwner || channelAuth.IsChannelInitiator) {
            return null;
        }

        // Non-owner, non-initiator participants may only update non-privileged fields (e.g. LastSeenDetailID)
        // on their own participant row — never Role, AgentID, or another participant's row.
        const targetUserId = userState.OldValue ?? userState.CurrentValue;
        if (!targetUserId || !UUIDsEqual(targetUserId, actor.ID)) {
            return 'Only the Agent Channel owner or an existing Initiator can modify other participants.';
        }
        const roleField = typeof this.GetFieldByName === 'function' ? this.GetFieldByName('Role') : null;
        const agentField = typeof this.GetFieldByName === 'function' ? this.GetFieldByName('AgentID') : null;
        if (roleField?.Dirty || agentField?.Dirty) {
            return 'Only the Agent Channel owner or an existing Initiator can modify participant Role or AgentID.';
        }
        return null;
    }

    private async evaluateDeleteAuthorization(): Promise<string | null> {
        const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : null;
        if (provider?.ProviderType !== 'Database') {
            return null;
        }
        const actor = this.ContextCurrentUser;
        if (isSystemOrOwnerUser(actor)) {
            return null;
        }
        if (!actor?.ID || actor.IsMagicLinkAnonymous) {
            return 'Authenticated non-anonymous user context is required to remove Agent Channel participants.';
        }

        const persisted = await this.resolveDeleteTargetIdentity(provider, actor);
        if (!persisted.AgentChannelID || !IsValidUUID(persisted.AgentChannelID)) {
            return 'Cannot verify Agent Channel participant ownership before deletion.';
        }

        const channelAuth = await this.loadChannelAuthorizationContext(provider, actor, persisted.AgentChannelID);
        if (!channelAuth.ExistsAndActive) {
            return channelAuth.ErrorMessage ?? 'Cannot remove participants from a missing or deleted Agent Channel.';
        }

        const isSelf = Boolean(persisted.UserID && UUIDsEqual(persisted.UserID, actor.ID));
        if (!isSelf && !channelAuth.IsChannelOwner && !channelAuth.IsChannelInitiator) {
            return 'Only the participant themselves, the Agent Channel owner, or an Initiator can remove a participant.';
        }
        return null;
    }

    private async resolveDeleteTargetIdentity(
        provider: IMetadataProvider,
        actor: UserInfo
    ): Promise<{ AgentChannelID: string | null; UserID: string | null }> {
        const channelState = readOldOrCurrentUuidField(this, 'AgentChannelID');
        const userState = readOldOrCurrentUuidField(this, 'UserID');
        if (channelState.OldValue && userState.OldValue) {
            return { AgentChannelID: channelState.OldValue, UserID: userState.OldValue };
        }
        if (this.ID && IsValidUUID(this.ID)) {
            const systemUser = await this.resolveSystemUser(provider, actor);
            const rv = RunView.FromMetadataProvider(provider);
            const res = await rv.RunView<ExistingParticipantRow>(
                {
                    EntityName: 'MJ: Agent Channel Participants',
                    ExtraFilter: `ID='${EscapeSQLString(this.ID.trim())}'`,
                    Fields: ['ID', 'AgentChannelID', 'UserID'],
                    MaxRows: 1,
                    SkipTotalRowCount: true,
                    ResultType: 'simple',
                },
                systemUser
            );
            if (res.Success && res.Results.length > 0) {
                return {
                    AgentChannelID: res.Results[0].AgentChannelID?.trim() ?? null,
                    UserID: res.Results[0].UserID?.trim() ?? null,
                };
            }
        }
        return {
            AgentChannelID: channelState.OldValue ?? channelState.CurrentValue,
            UserID: userState.OldValue ?? userState.CurrentValue,
        };
    }

    private async loadChannelAuthorizationContext(
        provider: IMetadataProvider,
        actor: UserInfo,
        agentChannelId: string
    ): Promise<ChannelAuthContext> {
        try {
            const systemUser = await this.resolveSystemUser(provider, actor);
            const rv = RunView.FromMetadataProvider(provider);
            const safeChannelId = EscapeSQLString(agentChannelId);

            const convParams: RunViewParams = {
                EntityName: 'MJ: Conversations',
                ExtraFilter: `ID='${safeChannelId}'`,
                Fields: ['ID', 'UserID', '__mj_DeletedAt'],
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
            };
            MarkInternalConversationSecurityQuery(convParams);

            const channelParams: RunViewParams = {
                EntityName: 'MJ: Agent Channels',
                ExtraFilter: `ID='${safeChannelId}'`,
                Fields: ['ID', '__mj_DeletedAt'],
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
            };
            MarkInternalConversationSecurityQuery(channelParams);

            const [convRes, channelRes] = await Promise.all([
                rv.RunView<ParentConversationRow>(convParams, systemUser),
                rv.RunView<ParentAgentChannelRow>(channelParams, systemUser),
            ]);

            if (!convRes.Success || !channelRes.Success) {
                LogError(
                    `MJAgentChannelParticipantEntityServer: failed verifying Agent Channel ${agentChannelId}: ` +
                        `${convRes.ErrorMessage || channelRes.ErrorMessage || 'query failed'}`
                );
                return {
                    ExistsAndActive: false,
                    IsChannelOwner: false,
                    IsChannelInitiator: false,
                    ErrorMessage: 'Unable to verify Agent Channel authorization.',
                };
            }

            const convRow = convRes.Results?.[0];
            const channelRow = channelRes.Results?.[0];
            if (!convRow || !channelRow || convRow.__mj_DeletedAt != null || channelRow.__mj_DeletedAt != null) {
                return {
                    ExistsAndActive: false,
                    IsChannelOwner: false,
                    IsChannelInitiator: false,
                    ErrorMessage: 'Cannot modify participants on a missing or deleted Agent Channel.',
                };
            }

            const isChannelOwner = Boolean(convRow.UserID && UUIDsEqual(convRow.UserID, actor.ID));
            if (isChannelOwner) {
                return { ExistsAndActive: true, IsChannelOwner: true, IsChannelInitiator: false };
            }

            const initiatorRes = await rv.RunView<ExistingParticipantRow>(
                {
                    EntityName: 'MJ: Agent Channel Participants',
                    ExtraFilter: `AgentChannelID='${safeChannelId}' AND UserID='${EscapeSQLString(actor.ID)}' AND Role = 'Initiator'`,
                    Fields: ['ID', 'Role'],
                    MaxRows: 1,
                    SkipTotalRowCount: true,
                    ResultType: 'simple',
                },
                systemUser
            );
            if (!initiatorRes.Success) {
                LogError(
                    `MJAgentChannelParticipantEntityServer: failed checking Initiator role on channel ${agentChannelId}: ${
                        initiatorRes.ErrorMessage ?? 'query failed'
                    }`
                );
                return {
                    ExistsAndActive: false,
                    IsChannelOwner: false,
                    IsChannelInitiator: false,
                    ErrorMessage: 'Unable to verify Agent Channel participant role.',
                };
            }
            const callerRow = initiatorRes.Results?.[0];
            const isInitiator = callerRow?.Role === 'Initiator';
            return { ExistsAndActive: true, IsChannelOwner: false, IsChannelInitiator: isInitiator };
        } catch (error) {
            LogError(
                `MJAgentChannelParticipantEntityServer: authorization lookup threw for channel ${agentChannelId}: ${
                    error instanceof Error ? error.message : String(error)
                }`
            );
            return {
                ExistsAndActive: false,
                IsChannelOwner: false,
                IsChannelInitiator: false,
                ErrorMessage: 'Unable to verify Agent Channel authorization.',
            };
        }
    }

    private async resolveSystemUser(provider: IMetadataProvider, fallbackActor: UserInfo): Promise<UserInfo> {
        return (
            (await WellKnownUserSource.Instance.GetSystemUser(provider)) ??
            UserCache.Instance.GetSystemUser() ??
            fallbackActor
        );
    }

    private recordDenied(type: 'create' | 'update' | 'delete', message: string): false {
        const result = new BaseEntityResult();
        result.Success = false;
        result.Type = type;
        result.Message = message;
        result.StartedAt = new Date();
        result.EndedAt = new Date();
        this.RegisterResultHistoryEntry(result);
        return false;
    }
}
