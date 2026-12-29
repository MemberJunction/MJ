import { createHash, randomUUID } from 'node:crypto';
import { Resolver, Query, Mutation, Arg, Ctx, ObjectType, Field, Int } from 'type-graphql';
import { ActionEngineServer } from '@memberjunction/actions';
import type { ChatMessage } from '@memberjunction/ai';
import {
    AgentRunner,
    DocumentToolLibrary,
    GovernedArtifactService,
    ResolvePresenceDomain,
    type ParsedMarkdownLogicalBlock
} from '@memberjunction/ai-agents';
import {
    AreWorkflowDraftContentsEqual,
    ParseWorkflowDraftContent,
    type ArtifactJsonValue,
    type ExecuteAgentResult,
    type MJAIAgentEntityExtended
} from '@memberjunction/ai-core-plus';
import {
    DiagramIdsEqual,
    ExportDiagramToJson,
    ImportDiagramFromJson,
    type DiagramDocument
} from '@memberjunction/diagram-core';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { IMetadataProvider, IsUniqueViolation, LogError, Metadata, RunView, UserInfo } from '@memberjunction/core';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import {
    ArtifactMetadataEngine,
    ArtifactPermissionEngine,
    BuildArtifactVersionConfigurationWithPreview,
    BuildBlockIdentityBinding,
    DocumentBlockSpec,
    DocumentLiveBlockEngine,
    IsValidThumbnailDataUrl,
    MJArtifactEntity,
    MJArtifactTypeEntity,
    MJArtifactVersionEntity,
    MJConversationDetailEntity,
    MJConversationDetailEntityExtended,
    MJScheduledJobEntity,
    ParseArtifactVersionConfiguration,
    ResolvedArtifactPermissions,
    ResolveArtifactTypeThumbnailPolicy,
    ValidateArtifactContentMutationAgainstLocks,
    ValidateFrozenBlockSnapshot
} from '@memberjunction/core-entities';
import { MarkTrustedServerRestoreSave } from '@memberjunction/core-entities-server';
import { SchedulingEngineBase } from '@memberjunction/scheduling-engine-base';

const MAX_FROZEN_SPEC_JSON_CHARS = 512 * 1024;
const MAX_RESTORE_VERSION_CONFLICT_RETRIES = 3;
import { ApiRoute } from '../apiRoot.js';
import { configInfo } from '../config.js';
import {
    ARTIFACT_COLLABORATION_WS_PATH,
    ArtifactCollaborationServer,
    COLLAB_SECRET_UNCONFIGURED_CODE,
    CollaborationSecretUnconfiguredError
} from '../collaboration/ArtifactCollaborationServer.js';
import {
    BuildRoomCapabilities,
    ResolveArtifactRoomKind,
    type ArtifactRoomKind,
    type CollaborationRoomCapabilities
} from '../collaboration/artifact-room-kind.js';
import {
    ComputeSuggestionTargetHash,
    DeriveStoredDiagramCandidate,
    DeriveStoredWorkflowCandidate,
} from '../collaboration/diagram-room-compaction.js';
import {
    AreDiagramDocumentsCanonicallyEqual,
    ParseBrowserDocumentSegmentId,
    ParseDocumentSegments,
    ResolveRenderedMarkdownQuoteToRawSlice
} from '@memberjunction/artifacts-core';
import {
    AuthorizeVisualReviewAction,
    BuildSafeVisualMentionContext,
    BuildVisualSuggestionRecord,
    DecodeAndVerifyDiagramDocBlockAnchor,
    MAX_FROZEN_SPEC_UTF8_BYTES,
    VerifyProtectedFrozenBlockSpec,
    type SelectorAwareDocumentBlockSpec,
    type VisualReviewAnchor
} from './diagram-review.js';
import {
    ACTION_SCHEDULED_JOB_TYPE_ID,
    BuildLivingReportJobConfiguration,
    LIVING_REPORT_ACTION_DRIVER_CLASS,
    LIVING_REPORT_DEFAULT_ACTION_ID,
    LIVING_REPORT_FALLBACK_PARAM_IDS,
    LivingReportParamIds,
    MAX_LIVING_REPORT_NAME_LENGTH,
    ParseLivingReportJobConfiguration,
    ValidateLivingReportScheduleInput,
} from '../collaboration/LivingReportScheduleHelpers.js';
import { ResolverBase } from '../generic/ResolverBase.js';
import { AppContext } from '../types.js';
import { WriteArtifactComplianceAudit } from '../operations/ArtifactComplianceAuditHelper.js';
import { RefuseScopeLimitedPrincipals } from '../auth/scopeLimitedAccess.js';

@ObjectType()
export class CollaborationTicketResult {
    @Field(() => Boolean)
    Success: boolean;

    @Field(() => String, { nullable: true })
    Ticket?: string;

    @Field(() => String, { nullable: true })
    WsPath?: string;

    @Field(() => String, { nullable: true })
    WsUrl?: string;

    @Field(() => String, { nullable: true })
    ExpiresAt?: string;

    @Field(() => Boolean)
    CanRead: boolean;

    @Field(() => Boolean)
    CanEdit: boolean;

    @Field(() => String, { nullable: true })
    RoomKind?: string;

    @Field(() => String, { nullable: true })
    CapabilitiesJson?: string;

    @Field(() => String, { nullable: true })
    ErrorMessage?: string;

    @Field(() => String, { nullable: true })
    ErrorCode?: string;
}

@ObjectType()
export class VerifyFrozenBlockSnapshotOutput {
    @Field(() => Boolean)
    Valid: boolean;

    @Field(() => Boolean)
    SnapshotVerified: boolean;

    @Field(() => String, { nullable: true })
    ErrorMessage?: string;
}

@ObjectType()
export class DocumentLiveBlockResultOutput {
    @Field(() => Boolean)
    Success: boolean;

    @Field(() => Boolean, { nullable: true })
    AccessDenied?: boolean;

    @Field(() => String, { nullable: true })
    ErrorMessage?: string;

    @Field(() => String)
    ResultJSON: string;
}

@ObjectType()
export class FreezeDocumentBlockResultOutput {
    @Field(() => Boolean)
    Success: boolean;

    @Field(() => String, { nullable: true })
    ErrorMessage?: string;

    @Field(() => String, { nullable: true })
    UpdatedSpecJSON?: string;
}

@ObjectType()
export class CommitArtifactInlineEditResultOutput {
    @Field(() => Boolean)
    Success: boolean;

    @Field(() => String, { nullable: true })
    ErrorMessage?: string;

    @Field(() => Boolean, { nullable: true })
    VersionSaved?: boolean;

    @Field(() => String, { nullable: true })
    VersionSaveError?: string;

    @Field(() => String, { nullable: true })
    VersionID?: string;

    @Field(() => Int, { nullable: true })
    VersionNumber?: number;
}

@ObjectType()
export class CreateInlineDelegatedArtifactResultOutput {
    @Field(() => Boolean)
    Success: boolean;

    @Field(() => String, { nullable: true })
    ErrorMessage?: string;

    @Field(() => String, { nullable: true })
    ArtifactID?: string;

    @Field(() => String, { nullable: true })
    VersionID?: string;
}

@ObjectType()
export class ProposeArtifactSuggestionOutput {
    @Field(() => Boolean)
    Success: boolean;

    @Field(() => String, { nullable: true })
    SuggestionID?: string;

    @Field(() => String, { nullable: true })
    ErrorCode?: string;

    @Field(() => String, { nullable: true })
    ErrorMessage?: string;

    @Field(() => String, { nullable: true })
    VersionID?: string;

    @Field(() => Int, { nullable: true })
    VersionNumber?: number;
}

@ObjectType()
export class ReviewArtifactSuggestionOutput {
    @Field(() => Boolean)
    Success: boolean;

    @Field(() => String, { nullable: true })
    Status?: string;

    @Field(() => String, { nullable: true })
    ErrorCode?: string;

    @Field(() => String, { nullable: true })
    ErrorMessage?: string;

    @Field(() => Boolean, { nullable: true })
    VersionSaved?: boolean;

    @Field(() => String, { nullable: true })
    VersionSaveError?: string;

    @Field(() => String, { nullable: true })
    VersionID?: string;

    @Field(() => Int, { nullable: true })
    VersionNumber?: number;

    @Field(() => String, { nullable: true })
    ReviewedAt?: string;
}

@ObjectType()
export class ArtifactPermissionsOutput {
    @Field(() => String)
    ArtifactID: string;

    @Field(() => Boolean)
    CanRead: boolean;

    @Field(() => Boolean)
    CanEdit: boolean;

    @Field(() => Boolean)
    CanDelete: boolean;

    @Field(() => Boolean)
    CanShare: boolean;

    @Field(() => String)
    Source: string;

    @Field(() => String)
    Reason: string;
}

/**
 * GraphQL resolver supporting single-use collaboration WebSocket ticket minting (`A3`),
 * viewer-scoped live MJ blocks, freeze/unfreeze snapshots, inline OLE child artifact creation
 * (such as `/whiteboard` inside a Document), and inline edit commits.
 */
@Resolver()
export class DocumentCollaborationResolver extends ResolverBase {
    private resolveProvider(context: AppContext): IMetadataProvider {
        const readWrite = context.providers?.find((p) => p.type === 'Read-Write')?.provider;
        const anyProv = context.providers?.[0]?.provider;
        return (readWrite ?? anyProv ?? Metadata.Provider) as IMetadataProvider;
    }

    @RefuseScopeLimitedPrincipals()
    @Mutation(() => CollaborationTicketResult)
    async MintArtifactCollaborationTicket(
        @Arg('artifactId', () => String) artifactId: string,
        @Ctx() context: AppContext,
        @Arg('clientProtocolVersion', () => Int, { nullable: true }) clientProtocolVersion?: number
    ): Promise<CollaborationTicketResult> {
        const user = this.GetUserFromPayload(context.userPayload);
        if (!user || user.IsMagicLinkAnonymous || user.MagicLinkScope) {
            return {
                Success: false,
                CanRead: false,
                CanEdit: false,
                ErrorMessage: user ? 'Magic Link sessions cannot access collaboration rooms.' : 'Authentication required.'
            };
        }

        const normalizedArtifactId = (artifactId ?? '').trim();
        if (!normalizedArtifactId) {
            return {
                Success: false,
                CanRead: false,
                CanEdit: false,
                ErrorMessage: 'artifactId is required.'
            };
        }

        await this.CheckAPIKeyScopeAuthorization('artifact:read', normalizedArtifactId, context.userPayload);

        const provider = this.resolveProvider(context);
        const perms = await ArtifactPermissionEngine.Instance.ResolvePermissions(
            provider,
            normalizedArtifactId,
            user
        );
        if (!perms.CanRead) {
            return {
                Success: false,
                CanRead: false,
                CanEdit: false,
                ErrorMessage: 'Access denied'
            };
        }

        let effectiveCanEdit = perms.CanEdit;
        if (context.userPayload.apiKeyHash && effectiveCanEdit) {
            const hasEditScope = await ArtifactCollaborationServer.Instance.CheckApiKeyScope(
                context.userPayload.apiKeyHash,
                'artifact:edit',
                normalizedArtifactId,
                user,
                true
            );
            if (!hasEditScope) {
                effectiveCanEdit = false;
            }
        }

        let resolvedRoomKind: ArtifactRoomKind | undefined;
        let resolvedCapabilities: CollaborationRoomCapabilities | undefined;
        try {
            const rv = RunView.FromMetadataProvider(provider);
            const lookupUser = UserCache.Instance.GetSystemUser() ?? user;
            const artMetaRes = await rv.RunView<{ ID: string; Type?: string | null; TypeID?: string | null }>(
                {
                    EntityName: 'MJ: Artifacts',
                    ExtraFilter: `ID='${EscapeSQLString(normalizedArtifactId)}'`,
                    Fields: ['ID', 'Type', 'TypeID'],
                    MaxRows: 1,
                    SkipTotalRowCount: true,
                    ResultType: 'simple'
                },
                lookupUser
            );
            const artRow = artMetaRes?.Success ? artMetaRes.Results?.[0] : undefined;
            if (artRow && (artRow.TypeID || artRow.Type)) {
                const kindRes = await ResolveArtifactRoomKind({
                    TypeID: artRow.TypeID,
                    TypeName: artRow.Type,
                    Provider: provider,
                    ContextUser: lookupUser,
                    ReloadOnMiss: true
                });
                if (!kindRes.Ok || !kindRes.RoomKind) {
                    return {
                        Success: false,
                        CanRead: true,
                        CanEdit: false,
                        ErrorMessage: kindRes.Reason ?? 'Artifact type metadata could not be resolved for collaboration.'
                    };
                }
                resolvedRoomKind = kindRes.RoomKind;
                const hasWorkflowVisuals =
                    kindRes.RoomKind === 'workflow'
                        ? await ArtifactCollaborationServer.Instance.HasWorkflowVisualRootsForArtifact(
                              normalizedArtifactId,
                              user,
                              provider
                          )
                        : false;
                resolvedCapabilities = BuildRoomCapabilities(kindRes.RoomKind, {
                    ClientProtocolVersion: clientProtocolVersion ?? null,
                    HasWorkflowVisuals: hasWorkflowVisuals
                });
                if (resolvedRoomKind === 'workflow' && resolvedCapabilities.WorkflowVisualsWritable === false) {
                    effectiveCanEdit = false;
                }
            }
        } catch {
            // Non-metadata provider mocks proceed without explicit room-kind binding
        }

        const effectiveClientProtocolVersion =
            typeof clientProtocolVersion === 'number' && Number.isFinite(clientProtocolVersion)
                ? clientProtocolVersion
                : 1;
        let issued: {
            Ticket: string;
            ExpiresAt: string;
            RoomKind?: ArtifactRoomKind;
            Capabilities?: CollaborationRoomCapabilities;
        };
        try {
            issued = ArtifactCollaborationServer.Instance.IssueTicket({
                ArtifactID: normalizedArtifactId,
                User: user,
                ApiKeyHash: context.userPayload.apiKeyHash,
                TokenExpiresAtMs: context.userPayload.tokenExpiresAtMs,
                Provider: provider,
                RoomKind: resolvedRoomKind,
                Capabilities: resolvedCapabilities,
                ClientProtocolVersion: effectiveClientProtocolVersion
            });
        } catch (err) {
            const message = err instanceof Error ? err.message : 'Live collaboration is unavailable on this server.';
            const errorCode =
                err instanceof CollaborationSecretUnconfiguredError
                    ? COLLAB_SECRET_UNCONFIGURED_CODE
                    : undefined;
            LogError(
                `DocumentCollaborationResolver.MintArtifactCollaborationTicket failed to issue ticket for artifact '${normalizedArtifactId}': ${message}`
            );
            return {
                Success: false,
                CanRead: true,
                CanEdit: effectiveCanEdit,
                ErrorMessage: message,
                ...(errorCode ? { ErrorCode: errorCode } : {})
            };
        }

        const wsPath = ApiRoute(ARTIFACT_COLLABORATION_WS_PATH);
        const configuredPublicUrl = (configInfo.publicUrl || process.env['MJAPI_PUBLIC_URL'] || '').trim();
        const wsUrl = configuredPublicUrl
            ? (configInfo.publicUrl
                  ? ApiRoute(ARTIFACT_COLLABORATION_WS_PATH, { absolute: true })
                  : `${configuredPublicUrl.replace(/\/+$/, '')}${ARTIFACT_COLLABORATION_WS_PATH}`
              ).replace(/^http/i, 'ws')
            : undefined;

        return {
            Success: true,
            Ticket: issued.Ticket,
            WsPath: wsPath,
            WsUrl: wsUrl,
            ExpiresAt: issued.ExpiresAt,
            CanRead: true,
            CanEdit: effectiveCanEdit,
            ...(issued.RoomKind ? { RoomKind: issued.RoomKind } : {}),
            ...(issued.Capabilities ? { CapabilitiesJson: JSON.stringify(issued.Capabilities) } : {})
        };
    }

    @Query(() => ArtifactPermissionsOutput)
    async ResolveArtifactPermissions(
        @Arg('artifactId', () => String) artifactId: string,
        @Ctx() context: AppContext
    ): Promise<ArtifactPermissionsOutput> {
        return await this.ResolveArtifactUserPermissions(artifactId, context);
    }

    @Query(() => ArtifactPermissionsOutput)
    async ResolveArtifactUserPermissions(
        @Arg('artifactId', () => String) artifactId: string,
        @Ctx() context: AppContext
    ): Promise<ArtifactPermissionsOutput> {
        const user = this.GetUserFromPayload(context.userPayload);
        if (!user || user.IsMagicLinkAnonymous || user.MagicLinkScope) {
            return {
                ArtifactID: artifactId,
                CanRead: false,
                CanEdit: false,
                CanDelete: false,
                CanShare: false,
                Source: 'Denied',
                Reason: user ? 'Magic Link sessions cannot access artifact permissions.' : 'Authentication required.'
            };
        }

        await this.CheckAPIKeyScopeAuthorization('artifact:read', artifactId, context.userPayload);

        const provider = this.resolveProvider(context);
        return await ArtifactPermissionEngine.Instance.ResolvePermissions(provider, artifactId, user);
    }

    @Query(() => VerifyFrozenBlockSnapshotOutput)
    async VerifyFrozenBlockSnapshot(
        @Arg('specJson', () => String) specJson: string,
        @Arg('hostArtifactId', () => String) hostArtifactId: string,
        @Ctx() context?: AppContext
    ): Promise<VerifyFrozenBlockSnapshotOutput> {
        const user = this.GetUserFromPayload(context?.userPayload);
        if (!user || user.IsMagicLinkAnonymous || user.MagicLinkScope) {
            return {
                Valid: false,
                SnapshotVerified: false,
                ErrorMessage: user ? 'Magic Link sessions cannot verify snapshots directly.' : 'Authentication required.'
            };
        }
        const normalizedHostId = (hostArtifactId ?? '').trim();
        await this.CheckAPIKeyScopeAuthorization('artifact:read', normalizedHostId || '*', context?.userPayload);
        if (!normalizedHostId || !IsValidUUID(normalizedHostId)) {
            return {
                Valid: false,
                SnapshotVerified: false,
                ErrorMessage: 'A valid hostArtifactId UUID is required to verify a frozen snapshot.'
            };
        }
        if (
            typeof specJson !== 'string' ||
            specJson.length > MAX_FROZEN_SPEC_JSON_CHARS ||
            Buffer.byteLength(specJson, 'utf8') > MAX_FROZEN_SPEC_UTF8_BYTES
        ) {
            return {
                Valid: false,
                SnapshotVerified: false,
                ErrorMessage: 'Frozen block specification exceeds maximum allowed size.'
            };
        }
        try {
            if (context) {
                const provider = this.resolveProvider(context);
                const hostPerms = await ArtifactPermissionEngine.Instance.ResolvePermissions(
                    provider,
                    normalizedHostId,
                    user
                );
                if (!hostPerms.CanRead) {
                    return {
                        Valid: false,
                        SnapshotVerified: false,
                        ErrorMessage: hostPerms.Reason || 'Permission denied on host artifact.'
                    };
                }
            }
            const spec = JSON.parse(specJson) as SelectorAwareDocumentBlockSpec;
            const validation = VerifyProtectedFrozenBlockSpec({
                Spec: spec,
                RawSpecJson: specJson,
                HostArtifactID: normalizedHostId
            });
            return {
                Valid: validation.Valid,
                SnapshotVerified: validation.SnapshotVerified,
                ErrorMessage: validation.ErrorMessage
            };
        } catch (err) {
            return {
                Valid: false,
                SnapshotVerified: false,
                ErrorMessage: err instanceof Error ? err.message : String(err)
            };
        }
    }

    @RefuseScopeLimitedPrincipals()
    @Query(() => DocumentLiveBlockResultOutput)
    async ExecuteDocumentLiveBlock(
        @Arg('specJson', () => String) specJson: string,
        @Ctx() context: AppContext,
        @Arg('hostArtifactId', () => String, { nullable: true }) hostArtifactId?: string
    ): Promise<DocumentLiveBlockResultOutput> {
        const user = this.GetUserFromPayload(context.userPayload);
        if (!user || user.IsMagicLinkAnonymous || user.MagicLinkScope) {
            return {
                Success: false,
                AccessDenied: true,
                ErrorMessage: user ? 'Magic Link sessions cannot execute live document blocks.' : 'Authentication required.',
                ResultJSON: '{}'
            };
        }

        const normalizedHostId = (hostArtifactId ?? '').trim();
        await this.CheckAPIKeyScopeAuthorization('artifact:read', normalizedHostId || '*', context.userPayload);

        if (!normalizedHostId) {
            return {
                Success: false,
                AccessDenied: true,
                ErrorMessage: 'hostArtifactId is required to execute a live document block.',
                ResultJSON: '{}'
            };
        }

        try {
            const provider = this.resolveProvider(context);
            const hostPerms = await ArtifactPermissionEngine.Instance.ResolvePermissions(
                provider,
                normalizedHostId,
                user
            );
            if (!hostPerms.CanRead) {
                return {
                    Success: false,
                    AccessDenied: true,
                    ErrorMessage: hostPerms.Reason || 'You do not have permission to read the host artifact.',
                    ResultJSON: '{}'
                };
            }

            if (
                typeof specJson !== 'string' ||
                specJson.length > MAX_FROZEN_SPEC_JSON_CHARS ||
                Buffer.byteLength(specJson, 'utf8') > MAX_FROZEN_SPEC_UTF8_BYTES
            ) {
                return {
                    Success: false,
                    AccessDenied: false,
                    ErrorMessage: 'Block specification exceeds maximum allowed size.',
                    ResultJSON: '{}'
                };
            }
            const spec = JSON.parse(specJson) as SelectorAwareDocumentBlockSpec;
            if (spec?.Mode === 'Frozen') {
                const verifyRes = VerifyProtectedFrozenBlockSpec({
                    Spec: spec,
                    RawSpecJson: specJson,
                    HostArtifactID: normalizedHostId
                });
                if (!verifyRes.Valid || !verifyRes.SnapshotVerified) {
                    return {
                        Success: false,
                        AccessDenied: true,
                        ErrorMessage: verifyRes.ErrorMessage || 'Frozen block snapshot verification failed.',
                        ResultJSON: '{}'
                    };
                }
            }
            const execResult = await DocumentLiveBlockEngine.Instance.ExecuteBlock(spec, user, provider, undefined, normalizedHostId);
            return {
                Success: execResult.Success,
                AccessDenied: execResult.AccessDenied,
                ErrorMessage: execResult.ErrorMessage,
                ResultJSON: JSON.stringify(execResult)
            };
        } catch (err) {
            return {
                Success: false,
                ErrorMessage: err instanceof Error ? err.message : String(err),
                ResultJSON: '{}'
            };
        }
    }

    @RefuseScopeLimitedPrincipals()
    @Mutation(() => FreezeDocumentBlockResultOutput)
    async FreezeDocumentLiveBlock(
        @Arg('specJson', () => String) specJson: string,
        @Arg('acknowledgeSecurityWarning', () => Boolean) acknowledgeSecurityWarning: boolean,
        @Ctx() context: AppContext,
        @Arg('hostArtifactId', () => String, { nullable: true }) hostArtifactId?: string
    ): Promise<FreezeDocumentBlockResultOutput> {
        const user = this.GetUserFromPayload(context.userPayload);
        if (!user || user.IsMagicLinkAnonymous || user.MagicLinkScope) {
            return {
                Success: false,
                ErrorMessage: user ? 'Magic Link sessions cannot mutate artifacts.' : 'Authentication required.'
            };
        }

        const normalizedHostId = (hostArtifactId ?? '').trim();
        await this.CheckAPIKeyScopeAuthorization('artifact:edit', normalizedHostId || '*', context.userPayload);

        if (!normalizedHostId) {
            return {
                Success: false,
                ErrorMessage: 'hostArtifactId is required to freeze a live document block.'
            };
        }

        try {
            const provider = this.resolveProvider(context);
            const hostPerms = await ArtifactPermissionEngine.Instance.ResolvePermissions(
                provider,
                normalizedHostId,
                user
            );
            if (!hostPerms.CanEdit) {
                return {
                    Success: false,
                    ErrorMessage:
                        hostPerms.Reason || 'You must have Edit permission on the host artifact to freeze a block.'
                };
            }

            if (
                typeof specJson !== 'string' ||
                specJson.length > MAX_FROZEN_SPEC_JSON_CHARS ||
                Buffer.byteLength(specJson, 'utf8') > MAX_FROZEN_SPEC_UTF8_BYTES
            ) {
                return {
                    Success: false,
                    ErrorMessage: 'Block specification exceeds maximum allowed size.'
                };
            }
            const spec = JSON.parse(specJson) as DocumentBlockSpec;
            const res = await DocumentLiveBlockEngine.Instance.FreezeBlock(
                spec,
                user,
                acknowledgeSecurityWarning,
                provider,
                undefined,
                normalizedHostId
            );
            const serializedUpdated = res.UpdatedSpec ? JSON.stringify(res.UpdatedSpec) : undefined;
            if (
                serializedUpdated &&
                (serializedUpdated.length > MAX_FROZEN_SPEC_JSON_CHARS ||
                    Buffer.byteLength(serializedUpdated, 'utf8') > MAX_FROZEN_SPEC_UTF8_BYTES)
            ) {
                return {
                    Success: false,
                    ErrorMessage: 'Frozen block snapshot exceeds maximum allowed size (512 KiB).'
                };
            }
            if (res.Success && res.UpdatedSpec?.FrozenSnapshot) {
                const postFreezeVerify = VerifyProtectedFrozenBlockSpec({
                    Spec: res.UpdatedSpec as SelectorAwareDocumentBlockSpec,
                    RawSpecJson: serializedUpdated,
                    HostArtifactID: normalizedHostId
                });
                if (postFreezeVerify.IsProtectedScene && (!postFreezeVerify.Valid || !postFreezeVerify.SnapshotVerified)) {
                    return {
                        Success: false,
                        ErrorMessage:
                            postFreezeVerify.ErrorMessage ||
                            'Protected Diagram/Workflow frozen snapshot failed scene projection verification.'
                    };
                }
            }
            if (res.Success) {
                void WriteArtifactComplianceAudit(provider, user, {
                    AuditLogTypeName: 'Artifact Block Frozen',
                    ArtifactID: normalizedHostId,
                    Summary: `Froze live block '${spec.BlockID}' (${spec.Kind}) into immutable snapshot.`,
                    Details: {
                        blockId: spec.BlockID,
                        blockKind: spec.Kind,
                        sourceArtifactId: spec.ArtifactID ?? null,
                    },
                });
            }
            return {
                Success: res.Success,
                ErrorMessage: res.ErrorMessage,
                UpdatedSpecJSON: serializedUpdated
            };
        } catch (err) {
            return {
                Success: false,
                ErrorMessage: err instanceof Error ? err.message : String(err)
            };
        }
    }

    @RefuseScopeLimitedPrincipals()
    @Mutation(() => CommitArtifactInlineEditResultOutput)
    async CommitArtifactInlineEdit(
        @Arg('artifactId', () => String) artifactId: string,
        @Arg('content', () => String) content: string,
        @Arg('saveVersion', () => Boolean, { nullable: true }) saveVersion: boolean = true,
        @Ctx() context: AppContext,
        @Arg('thumbnailDataUrl', () => String, { nullable: true }) thumbnailDataUrl?: string
    ): Promise<CommitArtifactInlineEditResultOutput> {
        const user = this.GetUserFromPayload(context.userPayload);
        if (!user || user.IsMagicLinkAnonymous || user.MagicLinkScope) {
            return {
                Success: false,
                ErrorMessage: user ? 'Magic Link sessions cannot mutate artifacts.' : 'Authentication required.'
            };
        }

        await this.CheckAPIKeyScopeAuthorization('artifact:edit', artifactId, context.userPayload);

        const provider = this.resolveProvider(context);
        const perms = await ArtifactPermissionEngine.Instance.ResolvePermissions(provider, artifactId, user);
        if (!perms.CanEdit) {
            return {
                Success: false,
                ErrorMessage: perms.Reason || 'You do not have permission to edit this artifact.'
            };
        }

        const validCapturedThumbnail = IsValidThumbnailDataUrl(thumbnailDataUrl) ? thumbnailDataUrl : null;
        const applied = await ArtifactCollaborationServer.Instance.ApplyServerContentMutation(
            artifactId,
            content,
            user,
            saveVersion,
            undefined,
            { capturedThumbnailDataUrl: validCapturedThumbnail, provider }
        );
        return {
            Success: applied.Success,
            VersionID: applied.VersionID,
            VersionNumber: applied.VersionNumber,
            ErrorMessage: applied.Success ? undefined : 'Failed to commit inline artifact edit.'
        };
    }

    @RefuseScopeLimitedPrincipals()
    @Mutation(() => CreateInlineDelegatedArtifactResultOutput)
    async CreateInlineDelegatedArtifact(
        @Arg('hostArtifactId', () => String) hostArtifactId: string,
        @Arg('name', () => String) name: string,
        @Arg('artifactTypeName', () => String) artifactTypeName: string,
        @Arg('initialContent', () => String) initialContent: string,
        @Ctx() context: AppContext
    ): Promise<CreateInlineDelegatedArtifactResultOutput> {
        const user = this.GetUserFromPayload(context.userPayload);
        if (!user || user.IsMagicLinkAnonymous || user.MagicLinkScope) {
            return {
                Success: false,
                ErrorMessage: user ? 'Magic Link sessions cannot mutate artifacts.' : 'Authentication required.'
            };
        }

        const normalizedHostId = (hostArtifactId ?? '').trim();
        await this.CheckAPIKeyScopeAuthorization('artifact:edit', normalizedHostId || '*', context.userPayload);
        await this.CheckAPIKeyScopeAuthorization('artifact:create', '*', context.userPayload);

        if (!normalizedHostId) {
            return { Success: false, ErrorMessage: 'hostArtifactId is required.' };
        }

        const provider = this.resolveProvider(context);
        const hostPerms = await ArtifactPermissionEngine.Instance.ResolvePermissions(
            provider,
            normalizedHostId,
            user
        );
        if (!hostPerms.CanEdit) {
            return {
                Success: false,
                ErrorMessage: 'You must have Edit permission on the host artifact to embed a new inline artifact.'
            };
        }

        await ArtifactMetadataEngine.Instance.Config(false, user, provider);
        const artType = ArtifactMetadataEngine.Instance.FindArtifactType(artifactTypeName);
        if (!artType) {
            return {
                Success: false,
                ErrorMessage: `Artifact type '${artifactTypeName}' was not found.`
            };
        }

        const artifactsEntityInfo =
            typeof provider.EntityByName === 'function' ? provider.EntityByName('MJ: Artifacts') : undefined;

        const rv = RunView.FromMetadataProvider(provider);
        const lookupUser = UserCache.Instance.GetSystemUser() ?? user;
        const hostRes = await rv.RunView<{ ID: string; EnvironmentID?: string }>(
            {
                EntityName: 'MJ: Artifacts',
                ExtraFilter: `ID='${EscapeSQLString(normalizedHostId)}'`,
                Fields: ['ID', 'EnvironmentID'],
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple'
            },
            lookupUser
        );
        if (!hostRes.Success || !hostRes.Results || hostRes.Results.length === 0) {
            return {
                Success: false,
                ErrorMessage: hostRes.ErrorMessage || `Host artifact '${normalizedHostId}' was not found.`
            };
        }
        const hostEnvironmentId = hostRes.Results[0].EnvironmentID;
        if (!hostEnvironmentId) {
            return {
                Success: false,
                ErrorMessage: `Host artifact '${normalizedHostId}' is missing EnvironmentID.`
            };
        }

        const childArtifact = await provider.GetEntityObject<MJArtifactEntity>('MJ: Artifacts', user);
        childArtifact.NewRecord();
        childArtifact.Name = name.trim() || `Embedded ${artifactTypeName}`;
        childArtifact.TypeID = artType.ID;
        childArtifact.UserID = user.ID;
        childArtifact.EnvironmentID = hostEnvironmentId;
        if (artifactsEntityInfo) {
            childArtifact.DelegateEntityID = artifactsEntityInfo.ID;
        }
        childArtifact.DelegateRecordID = normalizedHostId;

        const savedArtifact = await childArtifact.Save();
        if (!savedArtifact) {
            return {
                Success: false,
                ErrorMessage:
                    childArtifact.LatestResult?.CompleteMessage || 'Failed to create delegated child artifact.'
            };
        }

        try {
            const version = await provider.GetEntityObject<MJArtifactVersionEntity>('MJ: Artifact Versions', user);
            version.NewRecord();
            version.ArtifactID = childArtifact.ID;
            version.VersionNumber = 1;
            version.UserID = user.ID;
            version.Content = initialContent;
            version.ContentHash = createHash('sha256').update(initialContent, 'utf8').digest('hex');
            const enrichedConfig = BuildArtifactVersionConfigurationWithPreview(
                null,
                initialContent,
                artType.DriverClass ?? null,
                childArtifact.Name ?? null,
                {
                    ArtifactType: artType,
                    AllArtifactTypes: ArtifactMetadataEngine.Instance.ArtifactTypes ?? []
                }
            );
            if (enrichedConfig) {
                version.Configuration = enrichedConfig;
            }

            const savedVersion = await version.Save();
            if (!savedVersion) {
                const rolledBack = await childArtifact.Delete();
                if (!rolledBack) {
                    LogError(
                        `DocumentCollaborationResolver.CreateInlineDelegatedArtifact failed to roll back orphaned child artifact '${childArtifact.ID}': ${
                            childArtifact.LatestResult?.CompleteMessage ?? 'unknown error'
                        }`
                    );
                }
                return {
                    Success: false,
                    ErrorMessage:
                        version.LatestResult?.CompleteMessage || 'Failed to create initial artifact version.'
                };
            }

            return {
                Success: true,
                ArtifactID: childArtifact.ID,
                VersionID: version.ID
            };
        } catch (err) {
            try {
                const rolledBack = await childArtifact.Delete();
                if (!rolledBack) {
                    LogError(
                        `DocumentCollaborationResolver.CreateInlineDelegatedArtifact failed to roll back orphaned child artifact '${childArtifact.ID}' after error.`
                    );
                }
            } catch (rollbackErr) {
                LogError(
                    `DocumentCollaborationResolver.CreateInlineDelegatedArtifact rollback threw for '${childArtifact.ID}': ${
                        rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr)
                    }`
                );
            }
            return {
                Success: false,
                ErrorMessage: err instanceof Error ? err.message : String(err)
            };
        }
    }

    /**
     * Dispatches an `@mention` inside an anchored document comment (`comment`, `suggest`, or `edit` mode)
     * on the server after verifying API key scopes and permissions via {@link ArtifactPermissionEngine}.
     * - `agentMode === 'edit'` requires `artifact:edit` scope and `CanEdit === true` on `artifactId`.
     * - `agentMode === 'comment' | 'suggest'` requires `artifact:comment` scope and `CanRead === true` on `artifactId`.
     */
    @RefuseScopeLimitedPrincipals()
    @Mutation(() => ExecuteAnchoredCommentAgentMentionPayload)
    public async ExecuteAnchoredCommentAgentMention(
        @Arg('artifactId', () => String) artifactId: string,
        @Arg('agentHandle', () => String) agentHandle: string,
        @Arg('agentMode', () => String, { defaultValue: 'comment' }) agentMode: string,
        @Arg('commentBody', () => String) commentBody: string,
        @Arg('anchorQuote', () => String, { nullable: true }) anchorQuote: string | undefined,
        @Ctx() context: AppContext,
        @Arg('conversationId', () => String, { nullable: true }) conversationId?: string
    ): Promise<ExecuteAnchoredCommentAgentMentionPayload> {
        const user = this.GetUserFromPayload(context.userPayload) ?? context.userPayload?.userRecord;
        const provider = this.resolveProvider(context);
        const normalizedArtifactId = (artifactId ?? '').trim();
        const normalizedHandle = (agentHandle ?? '').trim().replace(/^@+/, '').trim();
        const normalizedConversationId = (conversationId ?? '').trim();
        const normalizedMode =
            agentMode === 'edit' ? 'edit' : agentMode === 'suggest' ? 'suggest' : 'comment';

        if (!user || !provider || !normalizedArtifactId || !normalizedHandle) {
            return {
                Success: false,
                AgentHandle: normalizedHandle,
                AgentMode: normalizedMode,
                ErrorMessage: 'Authenticated user, artifactId, and agentHandle are required.'
            };
        }
        if (user.IsMagicLinkAnonymous || user.MagicLinkScope) {
            return {
                Success: false,
                AgentHandle: normalizedHandle,
                AgentMode: normalizedMode,
                ErrorMessage: 'Magic Link sessions cannot invoke anchored comment agent mentions.'
            };
        }

        await this.CheckAPIKeyScopeAuthorization(
            normalizedMode === 'edit' ? 'artifact:edit' : 'artifact:comment',
            normalizedArtifactId,
            context.userPayload
        );

        const perms = await ArtifactPermissionEngine.Instance.ResolvePermissions(
            provider,
            normalizedArtifactId,
            user
        );
        if (normalizedMode === 'edit' && !perms.CanEdit) {
            return {
                Success: false,
                AgentHandle: normalizedHandle,
                AgentMode: normalizedMode,
                ErrorMessage: `Permission denied: User lacks CanEdit permission on artifact '${normalizedArtifactId}' for '@${normalizedHandle}' in edit mode.`
            };
        }
        if (!perms.CanRead) {
            return {
                Success: false,
                AgentHandle: normalizedHandle,
                AgentMode: normalizedMode,
                ErrorMessage: `Permission denied: User lacks CanRead permission on artifact '${normalizedArtifactId}'.`
            };
        }

        const trimmedQuote = (anchorQuote ?? '').trim();
        const escapedHandle = normalizedHandle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const trimmedInstruction = (commentBody ?? '')
            .replace(new RegExp(`@${escapedHandle}(?![A-Za-z0-9_-])`, 'gi'), '')
            .trim();

        const currentContent = await ArtifactCollaborationServer.Instance.GetRoomContent(
            normalizedArtifactId,
            user,
            provider
        );

        const artifactsEntityInfo =
            typeof provider.EntityByName === 'function' ? provider.EntityByName('MJ: Artifacts') : undefined;
        const linkedEntityFilter = artifactsEntityInfo
            ? ` AND LinkedEntityID='${EscapeSQLString(artifactsEntityInfo.ID)}'`
            : '';

        let matchedAnchorMetadataRaw: string | null | undefined;
        let matchedAnchorKeyRaw: string | null | undefined;
        if (normalizedConversationId.length > 0) {
            const rv = RunView.FromMetadataProvider(provider);
            const threadCheck = await rv.RunView<{ ID: string; AnchorMetadata?: string | null; AnchorKey?: string | null }>(
                {
                    EntityName: 'MJ: Conversations',
                    ExtraFilter: `ID='${EscapeSQLString(normalizedConversationId)}' AND LinkedRecordID='${EscapeSQLString(normalizedArtifactId)}'${linkedEntityFilter} AND AnchorType IS NOT NULL`,
                    Fields: ['ID', 'AnchorMetadata', 'AnchorKey'],
                    MaxRows: 1,
                    SkipTotalRowCount: true,
                    ResultType: 'simple'
                },
                user
            );
            const matchedThread = (threadCheck.Results ?? []).find((r) =>
                UUIDsEqual(r.ID, normalizedConversationId)
            );
            if (!threadCheck.Success || !matchedThread) {
                return {
                    Success: false,
                    AgentHandle: normalizedHandle,
                    AgentMode: normalizedMode,
                    ErrorMessage: 'Anchored comment thread not found.'
                };
            }
            matchedAnchorMetadataRaw = matchedThread.AnchorMetadata;
            matchedAnchorKeyRaw = matchedThread.AnchorKey;
        }

        const resolvedMentionDomain = await this.resolveSuggestionDomain(
            provider,
            user,
            normalizedArtifactId,
            matchedAnchorMetadataRaw
        );
        const parsedVisualAnchor =
            resolvedMentionDomain === 'diagram' || resolvedMentionDomain === 'workflow'
                ? this.parseVisualReviewAnchor(
                      resolvedMentionDomain,
                      matchedAnchorMetadataRaw,
                      trimmedQuote,
                      matchedAnchorKeyRaw
                  )
                : null;

        if (normalizedMode === 'edit') {
            if (resolvedMentionDomain === 'diagram' || resolvedMentionDomain === 'workflow') {
                const visualPreconditionErr = this.validateVisualEditPrecondition(
                    resolvedMentionDomain,
                    currentContent,
                    parsedVisualAnchor,
                    trimmedQuote
                );
                if (visualPreconditionErr) {
                    return {
                        Success: false,
                        AgentHandle: normalizedHandle,
                        AgentMode: normalizedMode,
                        ErrorMessage: visualPreconditionErr
                    };
                }
            } else {
                if (!trimmedQuote) {
                    return {
                        Success: false,
                        AgentHandle: normalizedHandle,
                        AgentMode: normalizedMode,
                        ErrorMessage: 'Edit mode requires a non-empty anchored quote to replace.'
                    };
                }
                if (!currentContent.includes(trimmedQuote)) {
                    return {
                        Success: false,
                        AgentHandle: normalizedHandle,
                        AgentMode: normalizedMode,
                        ErrorMessage: 'Anchored quote was not found in the current document content.'
                    };
                }
            }
        }

        const resolvedAgent = await this.resolveAgentByHandle(normalizedHandle, user, provider);
        if (!resolvedAgent.Agent) {
            return {
                Success: false,
                AgentHandle: normalizedHandle,
                AgentMode: normalizedMode,
                ErrorMessage:
                    resolvedAgent.ErrorMessage || `No active AI agent matching '@${normalizedHandle}' was found.`
            };
        }
        const agent = resolvedAgent.Agent;

        await this.CheckAPIKeyScopeAuthorization('agent:execute', agent.ID, context.userPayload);

        type MentionExecutionPayload =
            | {
                  replacement?: ArtifactJsonValue;
                  updatedContent?: string;
                  updatedQuote?: string;
                  reply?: string;
                  message?: string;
              }
            | string;
        let mentionContentForAgent = currentContent;
        if (resolvedMentionDomain === 'diagram' || resolvedMentionDomain === 'workflow') {
            const safeContext = BuildSafeVisualMentionContext({
                RoomKind: resolvedMentionDomain,
                CurrentContent: currentContent,
                Anchor: parsedVisualAnchor,
                AnchorQuote: trimmedQuote
            });
            if (safeContext) {
                mentionContentForAgent = safeContext;
            }
        }

        let promptQuote = trimmedQuote;
        if (resolvedMentionDomain === 'document' && trimmedQuote) {
            const parsedDocAnchor = this.parseSuggestionAnchorFields(matchedAnchorMetadataRaw, matchedAnchorKeyRaw);
            const rawDocBlockId = parsedDocAnchor.BlockID ?? parsedDocAnchor.SegmentID;
            const resolvedDoc = this.resolveCanonicalDocumentBlockAndSlice(currentContent, rawDocBlockId, trimmedQuote);
            if (resolvedDoc.OriginalSlice) {
                promptQuote = resolvedDoc.OriginalSlice;
            }
        }

        let agentResult: ExecuteAgentResult<MentionExecutionPayload>;
        try {
            const agentRunner = new AgentRunner(provider);
            const conversationMessages = this.buildAnchoredMentionMessages(
                normalizedMode,
                mentionContentForAgent,
                promptQuote,
                trimmedInstruction || (commentBody ?? '').trim(),
                resolvedMentionDomain
            );
            agentResult = await agentRunner.RunAgent<MentionExecutionPayload>({
                agent,
                conversationMessages,
                contextUser: user
            });
        } catch (runErr) {
            const msg = runErr instanceof Error ? runErr.message : String(runErr);
            LogError(`DocumentCollaborationResolver.ExecuteAnchoredCommentAgentMention error: ${msg}`);
            return {
                Success: false,
                AgentHandle: normalizedHandle,
                AgentMode: normalizedMode,
                ErrorMessage: `Failed to execute AI agent '@${agent.Name}': ${msg}`
            };
        }

        if (!agentResult?.success) {
            return {
                Success: false,
                AgentHandle: normalizedHandle,
                AgentMode: normalizedMode,
                ErrorMessage:
                    agentResult?.errorMessage ||
                    agentResult?.agentRun?.ErrorMessage ||
                    `AI agent '@${agent.Name}' execution failed.`
            };
        }

        const extracted = this.extractMentionAgentOutput(agentResult, normalizedMode);

        if (normalizedMode === 'edit') {
            const proposedFullContent = extracted.UpdatedDocumentContent;
            const proposedReplacement = extracted.Replacement;
            let nextContent: string | null = null;
            let editTargetToken: string | undefined;

            if (resolvedMentionDomain === 'diagram' || resolvedMentionDomain === 'workflow') {
                // F-4: Never splice text into serialized Diagram/Workflow JSON. Route both
                // `replacement` and `updatedContent` through the exact structured derivation
                // functions used by suggestion acceptance (enforcing anchor ElementID, JSON
                // escaping, and Workflow visual-only + overlay schema rules).
                const visualEdit = this.deriveVisualAgentEditContent(
                    resolvedMentionDomain,
                    currentContent,
                    parsedVisualAnchor,
                    trimmedQuote,
                    proposedReplacement,
                    proposedFullContent
                );
                if (visualEdit.NoChange) {
                    const noopReply = extracted.Reply || 'No changes were needed for the document.';
                    await this.persistAnchoredAgentReplyIfThreadExists(
                        provider,
                        user,
                        normalizedArtifactId,
                        trimmedQuote,
                        agent.ID,
                        noopReply,
                        normalizedConversationId || undefined
                    );
                    return {
                        Success: true,
                        AgentHandle: normalizedHandle,
                        AgentMode: normalizedMode,
                        ReplyBody: noopReply,
                        UpdatedContent: currentContent
                    };
                }
                if (visualEdit.MissingCandidate) {
                    const plainTextReply = (extracted.Reply ?? '').trim();
                    if (plainTextReply.length > 0) {
                        await this.persistAnchoredAgentReplyIfThreadExists(
                            provider,
                            user,
                            normalizedArtifactId,
                            trimmedQuote,
                            agent.ID,
                            plainTextReply,
                            normalizedConversationId || undefined
                        );
                        return {
                            Success: true,
                            AgentHandle: normalizedHandle,
                            AgentMode: normalizedMode,
                            ReplyBody: plainTextReply
                        };
                    }
                    return {
                        Success: false,
                        AgentHandle: normalizedHandle,
                        AgentMode: normalizedMode,
                        ErrorMessage: `AI agent '@${agent.Name}' did not produce a valid edit for the anchored element.`
                    };
                }
                if (visualEdit.Error || !visualEdit.NextContent) {
                    return {
                        Success: false,
                        AgentHandle: normalizedHandle,
                        AgentMode: normalizedMode,
                        ErrorMessage: visualEdit.Error || `AI agent '@${agent.Name}' produced an invalid ${resolvedMentionDomain} edit.`
                    };
                }
                nextContent = visualEdit.NextContent;
            } else if (typeof proposedFullContent === 'string' && proposedFullContent.trim().length > 0 && !proposedReplacement) {
                if (proposedFullContent === currentContent) {
                    const noopReply = extracted.Reply || 'No changes were needed for the document.';
                    await this.persistAnchoredAgentReplyIfThreadExists(
                        provider,
                        user,
                        normalizedArtifactId,
                        trimmedQuote,
                        agent.ID,
                        noopReply,
                        normalizedConversationId || undefined
                    );
                    return {
                        Success: true,
                        AgentHandle: normalizedHandle,
                        AgentMode: normalizedMode,
                        ReplyBody: noopReply,
                        UpdatedContent: currentContent
                    };
                }
                nextContent = proposedFullContent;
            } else {
                if (
                    typeof proposedReplacement !== 'string' ||
                    proposedReplacement.trim().length === 0 ||
                    proposedReplacement === trimmedQuote
                ) {
                    const plainTextReply = (extracted.Reply ?? '').trim();
                    if (plainTextReply.length > 0) {
                        await this.persistAnchoredAgentReplyIfThreadExists(
                            provider,
                            user,
                            normalizedArtifactId,
                            trimmedQuote,
                            agent.ID,
                            plainTextReply,
                            normalizedConversationId || undefined
                        );
                        return {
                            Success: true,
                            AgentHandle: normalizedHandle,
                            AgentMode: normalizedMode,
                            ReplyBody: plainTextReply
                        };
                    }
                    return {
                        Success: false,
                        AgentHandle: normalizedHandle,
                        AgentMode: normalizedMode,
                        ErrorMessage: `AI agent '@${agent.Name}' did not produce a valid replacement for the anchored quote.`
                    };
                }

                const quoteIdx = this.findDisambiguatedQuoteIndex(
                    currentContent,
                    trimmedQuote,
                    matchedAnchorMetadataRaw
                );
                if (quoteIdx < 0) {
                    return {
                        Success: false,
                        AgentHandle: normalizedHandle,
                        AgentMode: normalizedMode,
                        ErrorMessage: 'Anchored quote is no longer present in the current document content.'
                    };
                }
                nextContent =
                    currentContent.slice(0, quoteIdx) +
                    proposedReplacement +
                    currentContent.slice(quoteIdx + trimmedQuote.length);
                editTargetToken = proposedReplacement;
            }

            if (nextContent === currentContent) {
                const noopReply = extracted.Reply || 'No changes were needed for the document.';
                await this.persistAnchoredAgentReplyIfThreadExists(
                    provider,
                    user,
                    normalizedArtifactId,
                    trimmedQuote,
                    agent.ID,
                    noopReply,
                    normalizedConversationId || undefined
                );
                return {
                    Success: true,
                    AgentHandle: normalizedHandle,
                    AgentMode: normalizedMode,
                    ReplyBody: noopReply,
                    UpdatedContent: currentContent
                };
            }

            const mutated = await ArtifactCollaborationServer.Instance.ApplyServerContentMutation(
                normalizedArtifactId,
                nextContent,
                user,
                true,
                currentContent,
                { provider }
            );
            if (!mutated.Success) {
                return {
                    Success: false,
                    AgentHandle: normalizedHandle,
                    AgentMode: normalizedMode,
                    ErrorMessage: mutated.ErrorMessage || 'Failed to apply agent edit to collaboration room.'
                };
            }
            const resolvedMergedContent = mutated.MergedContent ?? nextContent;
            const rejectedCount = mutated.RejectedAgentHunks?.length ?? 0;
            let editReply: string;
            if (rejectedCount > 0) {
                const rejectedLinesPreview: string[] = [];
                if (Array.isArray(mutated.RejectedAgentHunks)) {
                    for (const hunk of mutated.RejectedAgentHunks) {
                        if (Array.isArray(hunk.RejectedAgentLines)) {
                            for (const line of hunk.RejectedAgentLines) {
                                const trimmed = line.trim();
                                if (trimmed.length > 0 && rejectedLinesPreview.length < 3) {
                                    rejectedLinesPreview.push(trimmed);
                                }
                            }
                        }
                        if (rejectedLinesPreview.length >= 3) {
                            break;
                        }
                    }
                }
                const previewSnippet =
                    rejectedLinesPreview.length > 0
                        ? ` (rejected: ${rejectedLinesPreview.map((l) => `"${l}"`).join(', ')})`
                        : '';
                const conflictSummary = `${rejectedCount} edit${
                    rejectedCount === 1 ? '' : 's'
                } not applied because of concurrent edits.${previewSnippet}`;
                const allAgentEditsRejected =
                    resolvedMergedContent === currentContent ||
                    (editTargetToken !== undefined && !resolvedMergedContent.includes(editTargetToken));
                if (allAgentEditsRejected) {
                    editReply = extracted.Reply
                        ? `${extracted.Reply} (${conflictSummary})`
                        : conflictSummary;
                } else {
                    const partialBase =
                        extracted.Reply ||
                        `Partially applied edit to anchored selection (saved as Version ${
                            mutated.VersionNumber ?? ''
                        }).`.trim();
                    editReply = `${partialBase} (${conflictSummary})`;
                }
            } else {
                editReply =
                    extracted.Reply ||
                    `Applied edit to anchored selection (saved as Version ${mutated.VersionNumber ?? ''}).`.trim();
            }
            await this.persistAnchoredAgentReplyIfThreadExists(
                provider,
                user,
                normalizedArtifactId,
                trimmedQuote,
                agent.ID,
                editReply,
                normalizedConversationId || undefined
            );
            return {
                Success: true,
                AgentHandle: normalizedHandle,
                AgentMode: normalizedMode,
                ReplyBody: editReply,
                UpdatedContent: resolvedMergedContent,
                VersionID: mutated.VersionID,
                VersionNumber: mutated.VersionNumber
            };
        }

        if (normalizedMode === 'suggest') {
            const replyBody = extracted.Reply;
            const proposedReplacement = extracted.Replacement;
            if (!replyBody && !proposedReplacement) {
                return {
                    Success: false,
                    AgentHandle: normalizedHandle,
                    AgentMode: normalizedMode,
                    ErrorMessage: `AI agent '@${agent.Name}' returned no suggestion output.`
                };
            }
            const finalReply = replyBody || `Suggested revision for "${trimmedQuote || 'anchored block'}".`;
            const allowServerProposal =
                perms.CanEdit ||
                resolvedMentionDomain === 'diagram' ||
                resolvedMentionDomain === 'workflow';
            const canPersistSuggestion =
                Boolean(proposedReplacement) &&
                allowServerProposal &&
                (Boolean(trimmedQuote) ||
                    resolvedMentionDomain === 'diagram' ||
                    resolvedMentionDomain === 'workflow');
            let suggestionSaved: boolean | undefined;
            let suggestionError: string | undefined;
            if (canPersistSuggestion && proposedReplacement) {
                const proposalRes = await this.persistStructuredSuggestion(provider, user, {
                    artifactId: normalizedArtifactId,
                    currentContent,
                    anchorQuote: trimmedQuote,
                    proposedReplacement,
                    rationale: finalReply,
                    agentName: agent.Name ?? normalizedHandle,
                    rawAnchorMetadata: matchedAnchorMetadataRaw,
                    rawAnchorKey: matchedAnchorKeyRaw
                });
                suggestionSaved = proposalRes.Success;
                if (!proposalRes.Success) {
                    suggestionError = proposalRes.ErrorMessage || 'Failed to persist proposed suggestion.';
                }
            }
            await this.persistAnchoredAgentReplyIfThreadExists(
                provider,
                user,
                normalizedArtifactId,
                trimmedQuote,
                agent.ID,
                finalReply,
                normalizedConversationId || undefined
            );
            if (suggestionSaved === false) {
                return {
                    Success: false,
                    AgentHandle: normalizedHandle,
                    AgentMode: normalizedMode,
                    ReplyBody: finalReply,
                    SuggestionSaved: false,
                    SuggestionError: suggestionError,
                    ErrorMessage: suggestionError
                };
            }
            return {
                Success: true,
                AgentHandle: normalizedHandle,
                AgentMode: normalizedMode,
                UpdatedContent: proposedReplacement || undefined,
                ReplyBody: finalReply,
                ...(suggestionSaved !== undefined ? { SuggestionSaved: suggestionSaved } : {})
            };
        }

        const commentReply = extracted.Reply;
        if (!commentReply) {
            return {
                Success: false,
                AgentHandle: normalizedHandle,
                AgentMode: normalizedMode,
                ErrorMessage: `AI agent '@${agent.Name}' returned an empty response.`
            };
        }
        await this.persistAnchoredAgentReplyIfThreadExists(
            provider,
            user,
            normalizedArtifactId,
            trimmedQuote,
            agent.ID,
            commentReply,
            normalizedConversationId || undefined
        );
        return {
            Success: true,
            AgentHandle: normalizedHandle,
            AgentMode: normalizedMode,
            ReplyBody: commentReply
        };
    }

    private async resolveAgentByHandle(
        handle: string,
        user: UserInfo,
        provider?: IMetadataProvider | null
    ): Promise<{ Agent: MJAIAgentEntityExtended | null; ErrorMessage?: string }> {
        const stripped = handle.trim().replace(/^@+/, '').trim();
        if (!stripped) {
            return { Agent: null, ErrorMessage: 'Agent handle is required.' };
        }
        const effectiveProvider = provider ?? Metadata.Provider;
        const aiEngine = effectiveProvider
            ? (AIEngineBase.GetProviderInstance<AIEngineBase>(effectiveProvider, AIEngineBase) as AIEngineBase)
            : AIEngineBase.Instance;
        try {
            await aiEngine.Config(false, user, effectiveProvider ?? undefined);
        } catch (cfgErr) {
            const msg = cfgErr instanceof Error ? cfgErr.message : String(cfgErr);
            LogError(`DocumentCollaborationResolver.resolveAgentByHandle failed to configure AIEngine for '@${stripped}': ${msg}`);
            return {
                Agent: null,
                ErrorMessage: `Unable to load AI agent catalog for '@${stripped}': ${msg}`
            };
        }

        const agents = aiEngine.Agents ?? [];
        const lower = stripped.toLowerCase();
        const collapsed = lower.replace(/[\s_-]+/g, '');

        const exactMatches = agents.filter((a) => (a.Name ?? '').trim().toLowerCase() === lower);
        const normalizedMatches =
            exactMatches.length > 0
                ? exactMatches
                : agents.filter(
                      (a) => (a.Name ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '') === collapsed
                  );

        if (normalizedMatches.length === 0) {
            return {
                Agent: null,
                ErrorMessage: `No AI agent matching '@${stripped}' was found.`
            };
        }

        const activeAgent = normalizedMatches.find((a) => a.Status === 'Active');
        if (!activeAgent) {
            return {
                Agent: null,
                ErrorMessage: `AI agent '${normalizedMatches[0].Name}' is not active (Status: ${normalizedMatches[0].Status}).`
            };
        }

        if (typeof aiEngine.CanUserRunAgent === 'function') {
            let canRun = false;
            try {
                canRun = await aiEngine.CanUserRunAgent(activeAgent.ID, user);
            } catch (permErr) {
                const msg = permErr instanceof Error ? permErr.message : String(permErr);
                LogError(
                    `DocumentCollaborationResolver.resolveAgentByHandle failed CanUserRunAgent for '${activeAgent.Name}': ${msg}`
                );
                return {
                    Agent: null,
                    ErrorMessage: `Unable to verify run permission for AI agent '${activeAgent.Name}'.`
                };
            }
            if (!canRun) {
                return {
                    Agent: null,
                    ErrorMessage: `User does not have permission to run AI agent '${activeAgent.Name}'.`
                };
            }
        }

        return { Agent: activeAgent };
    }

    private buildAnchoredMentionMessages(
        mode: 'comment' | 'suggest' | 'edit',
        documentContent: string,
        anchoredQuote: string,
        instruction: string,
        domain?: 'document' | 'spreadsheet' | 'slides' | 'diagram' | 'workflow'
    ): ChatMessage[] {
        let modeGuidance: string;
        if (domain === 'workflow' && mode === 'suggest') {
            modeGuidance =
                'Respond with a JSON object {"reply": "<rationale for visual suggestion>", "replacement": "<JSON string containing ONLY a Workflow visual overlay patch using top-level keys from VisualNodesByID, VisualEdgesByID, VisualGroupsByID, VisualAnnotationsByID, or VisualSettings — for example {\\"VisualNodesByID\\":{\\"<stepId>\\":{\\"Position\\":{\\"X\\":260,\\"Y\\":120},\\"Size\\":{\\"Width\\":220,\\"Height\\":72}}}} — or a complete visual-only Workflow draft JSON. Never return plain text, markdown, a bare {Position,Size} object, or executable step/path changes in replacement>"}.';
        } else if (domain === 'workflow' && mode === 'edit') {
            modeGuidance =
                'Workflow artifacts permit visual overlay changes only through this channel. Respond with a JSON object {"reply": "<short explanation>", "replacement": "<JSON string containing ONLY a Workflow visual overlay patch using top-level keys from VisualNodesByID, VisualEdgesByID, VisualGroupsByID, VisualAnnotationsByID, or VisualSettings, or a complete visual-only Workflow draft JSON>"}.';
        } else if (domain === 'diagram' && mode === 'suggest') {
            modeGuidance =
                'Respond with a JSON object {"reply": "<rationale for suggestion>", "replacement": "<replacement label text for the anchored element, a JSON patch object for mutable element fields, a typed DiagramCrdtOperation or array of operations, or a canonical DiagramDocument JSON string>"}.';
        } else if (domain === 'diagram' && mode === 'edit') {
            modeGuidance =
                'Respond with a JSON object {"reply": "<short explanation>", "replacement": "<replacement label text for the anchored element, a JSON patch object for mutable element fields, a typed DiagramCrdtOperation or array of operations, or a canonical DiagramDocument JSON string>"}.';
        } else {
            modeGuidance =
                mode === 'edit'
                    ? 'Respond with a JSON object {"reply": "<short explanation>", "replacement": "<exact replacement markdown for the anchored quote>"}. Only include the replacement text for the anchored quote itself in "replacement".'
                    : mode === 'suggest'
                      ? 'Respond with a JSON object {"reply": "<rationale for suggestion>", "replacement": "<suggested replacement markdown for the anchored quote>"}.'
                      : 'Respond directly and concisely to the user instruction regarding the anchored passage.';
        }

        const userPromptParts: string[] = [
            `Mode: ${mode}`,
            modeGuidance,
            anchoredQuote ? `Anchored Quote:\n"""\n${anchoredQuote}\n"""` : '',
            `User Instruction:\n${instruction}`,
            documentContent ? `Document Context:\n"""\n${documentContent}\n"""` : ''
        ].filter((part) => part.length > 0);

        return [
            {
                role: 'user',
                content: userPromptParts.join('\n\n')
            }
        ];
    }

    private findDisambiguatedQuoteIndex(
        content: string,
        quote: string,
        rawAnchorMetadata?: string | null
    ): number {
        const firstIdx = content.indexOf(quote);
        if (firstIdx < 0) {
            return -1;
        }
        const secondIdx = content.indexOf(quote, firstIdx + 1);
        if (secondIdx < 0 || !rawAnchorMetadata) {
            return firstIdx;
        }

        const occurrences: number[] = [];
        let cursor = firstIdx;
        while (cursor >= 0) {
            occurrences.push(cursor);
            cursor = content.indexOf(quote, cursor + Math.max(1, quote.length));
        }

        try {
            const parsedJson = JSON.parse(rawAnchorMetadata) as {
                from?: number;
                startOffset?: number;
                offset?: number;
                BlockID?: string;
                blockId?: string;
                SegmentID?: string;
                segmentId?: string;
                SlideID?: string;
                slideId?: string;
            };
            const targetOffset =
                typeof parsedJson.from === 'number'
                    ? parsedJson.from
                    : typeof parsedJson.startOffset === 'number'
                      ? parsedJson.startOffset
                      : typeof parsedJson.offset === 'number'
                        ? parsedJson.offset
                        : null;
            if (targetOffset !== null && Number.isFinite(targetOffset)) {
                let bestIdx = firstIdx;
                let bestDist = Math.abs(firstIdx - targetOffset);
                for (const occ of occurrences) {
                    const dist = Math.abs(occ - targetOffset);
                    if (dist < bestDist) {
                        bestDist = dist;
                        bestIdx = occ;
                    }
                }
                return bestIdx;
            }

            const structuredAnchor = DocumentLiveBlockEngine.Instance.ParseArtifactCommentAnchor(rawAnchorMetadata);
            const blockToken =
                structuredAnchor?.BlockID ??
                structuredAnchor?.SegmentID ??
                structuredAnchor?.SlideID ??
                parsedJson.BlockID ??
                parsedJson.blockId ??
                parsedJson.SegmentID ??
                parsedJson.segmentId ??
                parsedJson.SlideID ??
                parsedJson.slideId;
            if (typeof blockToken === 'string' && blockToken.trim().length > 0) {
                const tokenPos = content.indexOf(blockToken.trim());
                if (tokenPos >= 0) {
                    const afterToken = occurrences.find((occ) => occ >= tokenPos);
                    if (afterToken !== undefined) {
                        return afterToken;
                    }
                }
            }
        } catch {
            // Fall back to first occurrence when AnchorMetadata is malformed
        }

        return firstIdx;
    }

    private extractMentionAgentOutput(
        agentResult: ExecuteAgentResult<{
            replacement?: ArtifactJsonValue;
            updatedContent?: string;
            updatedQuote?: string;
            reply?: string;
            message?: string;
        } | string>,
        _mode: 'comment' | 'suggest' | 'edit'
    ): { Reply?: string; Replacement?: string; UpdatedDocumentContent?: string } {
        type StructuredMentionPayload = {
            replacement?: ArtifactJsonValue;
            updatedContent?: string;
            updatedQuote?: string;
            reply?: string;
            message?: string;
        };
        const parseStructuredCandidate = (
            raw: StructuredMentionPayload | string | null | undefined
        ): { Reply?: string; Replacement?: string; UpdatedDocumentContent?: string } | null => {
            if (!raw) {
                return null;
            }
            if (typeof raw === 'object' && !Array.isArray(raw)) {
                const rep =
                    typeof raw.replacement === 'string'
                        ? raw.replacement
                        : raw.replacement !== undefined && raw.replacement !== null && typeof raw.replacement === 'object'
                          ? JSON.stringify(raw.replacement)
                          : typeof raw.updatedQuote === 'string'
                            ? raw.updatedQuote
                            : undefined;
                const fullDoc = typeof raw.updatedContent === 'string' ? raw.updatedContent : undefined;
                const reply =
                    typeof raw.reply === 'string'
                        ? raw.reply.trim()
                        : typeof raw.message === 'string'
                          ? raw.message.trim()
                          : undefined;
                if (rep !== undefined || fullDoc !== undefined || reply !== undefined) {
                    return { Reply: reply, Replacement: rep, UpdatedDocumentContent: fullDoc };
                }
                return null;
            }
            if (typeof raw === 'string') {
                const trimmed = raw.trim();
                if (!trimmed) {
                    return null;
                }
                const fencedMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
                const jsonCandidate = fencedMatch ? fencedMatch[1].trim() : trimmed;
                if (jsonCandidate.startsWith('{') && jsonCandidate.endsWith('}')) {
                    try {
                        const parsed = JSON.parse(jsonCandidate) as StructuredMentionPayload;
                        return parseStructuredCandidate(parsed);
                    } catch {
                        // Fall through to plain text handling
                    }
                }
            }
            return null;
        };

        const fromPayload = parseStructuredCandidate(agentResult.payload);
        if (fromPayload) {
            return fromPayload;
        }
        const fromFinalPayload = parseStructuredCandidate(agentResult.agentRun?.FinalPayload);
        if (fromFinalPayload) {
            return fromFinalPayload;
        }
        const rawRunMessage = (agentResult.agentRun?.Message ?? '').trim();
        const fromMessageJson = parseStructuredCandidate(rawRunMessage);
        if (fromMessageJson) {
            return fromMessageJson;
        }

        // Plain non-JSON agent text is treated strictly as a conversational reply (`P0-15`),
        // never as a document replacement string.
        if (typeof agentResult.payload === 'string' && agentResult.payload.trim().length > 0) {
            return { Reply: agentResult.payload.trim() };
        }
        if (rawRunMessage.length > 0) {
            return { Reply: rawRunMessage };
        }
        return {};
    }

    private async persistAnchoredAgentReplyIfThreadExists(
        provider: IMetadataProvider,
        user: UserInfo,
        artifactId: string,
        anchorQuote: string,
        agentId: string,
        replyMessage: string,
        conversationId?: string
    ): Promise<void> {
        if (!replyMessage.trim()) {
            return;
        }
        try {
            const rv = RunView.FromMetadataProvider(provider);
            const artifactsEntityInfo =
                typeof provider.EntityByName === 'function' ? provider.EntityByName('MJ: Artifacts') : undefined;
            const linkedEntityFilter = artifactsEntityInfo
                ? ` AND LinkedEntityID='${EscapeSQLString(artifactsEntityInfo.ID)}'`
                : '';
            const conversationFilterPrefix = conversationId
                ? `ID='${EscapeSQLString(conversationId)}' AND `
                : '';
            const convRes = await rv.RunView<{
                ID: string;
                AnchorMetadata?: string | null;
            }>(
                {
                    EntityName: 'MJ: Conversations',
                    ExtraFilter: `${conversationFilterPrefix}LinkedRecordID='${EscapeSQLString(artifactId)}'${linkedEntityFilter} AND AnchorType IS NOT NULL`,
                    OrderBy: '__mj_CreatedAt DESC',
                    Fields: ['ID', 'AnchorMetadata'],
                    MaxRows: 10,
                    SkipTotalRowCount: true,
                    ResultType: 'simple'
                },
                user
            );
            if (!convRes.Success) {
                LogError(
                    `DocumentCollaborationResolver.persistAnchoredAgentReplyIfThreadExists failed querying anchored conversations for artifact '${artifactId}': ${
                        convRes.ErrorMessage || 'RunView returned Success=false'
                    }`
                );
                return;
            }
            if (!convRes.Results || convRes.Results.length === 0) {
                LogError(
                    `DocumentCollaborationResolver.persistAnchoredAgentReplyIfThreadExists found no anchored conversation threads on artifact '${artifactId}' (conversationId=${
                        conversationId ?? 'none'
                    }, anchorQuote=${anchorQuote ? JSON.stringify(anchorQuote.slice(0, 80)) : 'none'}).`
                );
                return;
            }

            let targetConversationId: string | undefined;
            if (conversationId) {
                const matched = convRes.Results.find((row) => UUIDsEqual(row.ID, conversationId));
                targetConversationId = matched?.ID;
            } else if (anchorQuote) {
                for (const row of convRes.Results) {
                    if (!row.AnchorMetadata) {
                        continue;
                    }
                    try {
                        const meta = JSON.parse(row.AnchorMetadata) as {
                            quote?: string;
                            status?: string;
                        };
                        if (meta.status !== 'Resolved' && meta.quote?.trim() === anchorQuote) {
                            targetConversationId = row.ID;
                            break;
                        }
                    } catch (parseErr) {
                        LogError(
                            `DocumentCollaborationResolver.persistAnchoredAgentReplyIfThreadExists failed parsing AnchorMetadata on conversation '${row.ID}': ${
                                parseErr instanceof Error ? parseErr.message : String(parseErr)
                            }`
                        );
                    }
                }
            }
            if (!targetConversationId) {
                LogError(
                    `DocumentCollaborationResolver.persistAnchoredAgentReplyIfThreadExists could not match an open anchored thread on artifact '${artifactId}' (conversationId=${
                        conversationId ?? 'none'
                    }, anchorQuote=${anchorQuote ? JSON.stringify(anchorQuote.slice(0, 80)) : 'none'}).`
                );
                return;
            }

            const detail = await provider.GetEntityObject<MJConversationDetailEntityExtended>(
                'MJ: Conversation Details',
                user
            );
            detail.NewRecord();
            detail.ConversationID = targetConversationId;
            detail.Role = 'AI';
            detail.AgentID = agentId;
            detail.UserID = user.ID;
            detail.Message = replyMessage;
            detail.Status = 'Complete';
            // Mark server-authored so the A19 conversation detail write gate accepts this AI reply row.
            detail.MarkServerAuthoredReply?.();
            const saved = await detail.Save();
            if (!saved) {
                LogError(
                    `DocumentCollaborationResolver.persistAnchoredAgentReplyIfThreadExists failed to save AI reply on conversation '${targetConversationId}': ${
                        detail.LatestResult?.CompleteMessage ?? 'Save() returned false'
                    }`
                );
            } else {
                ArtifactCollaborationServer.Instance.PublishCommentInvalidationSignal(
                    artifactId,
                    targetConversationId,
                    Date.now(),
                    provider,
                    user
                );
            }
        } catch (err) {
            LogError(
                `DocumentCollaborationResolver.persistAnchoredAgentReplyIfThreadExists error: ${
                    err instanceof Error ? err.message : String(err)
                }`
            );
        }
    }

    private validateVisualEditPrecondition(
        domain: 'diagram' | 'workflow',
        currentContent: string,
        anchor: VisualReviewAnchor | null,
        trimmedQuote: string
    ): string | null {
        if (!anchor && !trimmedQuote) {
            return 'Edit mode requires a visual anchor or non-empty anchored quote.';
        }
        if (domain === 'diagram') {
            let doc: DiagramDocument;
            try {
                doc = ImportDiagramFromJson(currentContent);
            } catch {
                return 'Current Diagram content is invalid.';
            }
            if (anchor?.ElementID && anchor.Kind !== 'canvas' && anchor.ElementID !== 'root') {
                const list: ReadonlyArray<{ ID: string }> =
                    anchor.Kind === 'node'
                        ? doc.Nodes
                        : anchor.Kind === 'edge'
                          ? doc.Edges
                          : anchor.Kind === 'group'
                            ? doc.Groups
                            : (doc.Annotations ?? []);
                if (!list.some((item) => DiagramIdsEqual(item.ID, anchor.ElementID))) {
                    return `Anchored ${anchor.Kind} '${anchor.ElementID}' was not found in the current diagram.`;
                }
            }
            return null;
        }
        const draft = ParseWorkflowDraftContent(currentContent);
        if (!draft) {
            return 'Current Workflow draft content is invalid.';
        }
        if (anchor?.ElementID && anchor.Kind !== 'canvas' && anchor.ElementID !== 'root') {
            if (anchor.Kind === 'node') {
                const steps = Object.keys(draft.StepsByID ?? {});
                if (!steps.some((k) => DiagramIdsEqual(k, anchor.ElementID))) {
                    return `Anchored step '${anchor.ElementID}' was not found in the current workflow draft.`;
                }
            } else if (anchor.Kind === 'edge') {
                const paths = Object.keys(draft.PathsByID ?? {});
                if (!paths.some((k) => DiagramIdsEqual(k, anchor.ElementID))) {
                    return `Anchored path '${anchor.ElementID}' was not found in the current workflow draft.`;
                }
            }
        }
        return null;
    }

    private deriveVisualAgentEditContent(
        domain: 'diagram' | 'workflow',
        currentContent: string,
        anchor: VisualReviewAnchor | null,
        trimmedQuote: string,
        proposedReplacement?: string,
        proposedFullContent?: string
    ): { NextContent?: string; NoChange?: boolean; MissingCandidate?: boolean; Error?: string } {
        const rawCandidate =
            typeof proposedReplacement === 'string' && proposedReplacement.trim().length > 0
                ? proposedReplacement
                : typeof proposedFullContent === 'string' && proposedFullContent.trim().length > 0
                  ? proposedFullContent
                  : '';
        if (!rawCandidate) {
            return { MissingCandidate: true };
        }
        if (domain === 'diagram') {
            const derived = DeriveStoredDiagramCandidate(
                null,
                currentContent,
                { OriginalSlice: trimmedQuote, ProposedReplacement: rawCandidate },
                anchor
            );
            if (!derived.Doc) {
                return { Error: derived.Error || 'Invalid Diagram edit produced by AI agent.' };
            }
            const nextJson = ExportDiagramToJson(derived.Doc, false);
            if (AreDiagramDocumentsCanonicallyEqual(currentContent, nextJson)) {
                return { NoChange: true };
            }
            return { NextContent: nextJson };
        }
        const wfDerived = DeriveStoredWorkflowCandidate(currentContent, {
            OriginalSlice: trimmedQuote,
            ProposedReplacement: rawCandidate
        });
        if (!wfDerived.DraftJson) {
            return { Error: wfDerived.Error || 'Invalid Workflow visual edit produced by AI agent.' };
        }
        if (AreWorkflowDraftContentsEqual(currentContent, wfDerived.DraftJson)) {
            return { NoChange: true };
        }
        return { NextContent: wfDerived.DraftJson };
    }

    private async persistStructuredSuggestion(
        provider: IMetadataProvider,
        user: UserInfo,
        params: {
            artifactId: string;
            currentContent: string;
            anchorQuote: string;
            proposedReplacement: string;
            rationale: string;
            agentName: string;
            rawAnchorMetadata?: string | null;
            rawAnchorKey?: string | null;
        }
    ): Promise<{ Success: boolean; SuggestionID?: string; ErrorMessage?: string }> {
        try {
            const proposeAuth = await AuthorizeVisualReviewAction({
                Provider: provider,
                User: user,
                ArtifactID: params.artifactId,
                Action: 'propose'
            });
            if (!proposeAuth.Allowed) {
                return {
                    Success: false,
                    ErrorMessage: proposeAuth.Reason || 'Permission denied: cannot propose suggestions on this artifact.'
                };
            }
            const domain = await this.resolveSuggestionDomain(provider, user, params.artifactId, params.rawAnchorMetadata);
            const record = this.buildStructuredSuggestionRecord(domain, user, params);
            const res = await ArtifactCollaborationServer.Instance.ApplyServerSuggestionProposal({
                ArtifactID: params.artifactId,
                SuggestionRecord: record,
                User: user,
                Provider: provider,
                AgentName: params.agentName
            });
            if (!res.Success) {
                LogError(
                    `DocumentCollaborationResolver.persistStructuredSuggestion failed for artifact '${params.artifactId}': ${
                        res.ErrorMessage || 'unknown error'
                    }`
                );
            }
            return {
                Success: res.Success,
                SuggestionID: res.SuggestionID,
                ErrorMessage: res.ErrorMessage
            };
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            LogError(
                `DocumentCollaborationResolver.persistStructuredSuggestion error for artifact '${params.artifactId}': ${message}`
            );
            return { Success: false, ErrorMessage: message };
        }
    }

    private parseSuggestionAnchorFields(
        rawAnchorMetadata?: string | null,
        rawAnchorKey?: string | null
    ): {
        BlockID?: string;
        SegmentID?: string;
        SheetID?: string;
        Range?: string;
        SlideID?: string;
        RegionID?: string;
    } {
        const cleanedAnchorKey =
            typeof rawAnchorKey === 'string' &&
            rawAnchorKey.trim().length > 0 &&
            rawAnchorKey.trim() !== 'doc-root' &&
            !rawAnchorKey.trim().startsWith('diagram:') &&
            !rawAnchorKey.trim().startsWith('workflow:')
                ? rawAnchorKey.trim()
                : undefined;

        if (!rawAnchorMetadata || !rawAnchorMetadata.trim()) {
            return cleanedAnchorKey ? { SegmentID: cleanedAnchorKey } : {};
        }
        const structured = DocumentLiveBlockEngine.Instance.ParseArtifactCommentAnchor(rawAnchorMetadata);
        let rawJson: {
            BlockID?: string;
            blockId?: string;
            SegmentID?: string;
            segmentId?: string;
            SheetID?: string;
            sheetId?: string;
            Range?: string;
            range?: string;
            SlideID?: string;
            slideId?: string;
            RegionID?: string;
            regionId?: string;
        } = {};
        try {
            const parsed = JSON.parse(rawAnchorMetadata) as typeof rawJson;
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                rawJson = parsed;
            }
        } catch {
            // Non-JSON metadata; rely on structured parser output only.
        }
        const pick = (...candidates: Array<string | undefined>): string | undefined => {
            for (const candidate of candidates) {
                if (typeof candidate === 'string' && candidate.trim().length > 0) {
                    return candidate.trim();
                }
            }
            return undefined;
        };
        return {
            BlockID: pick(structured?.BlockID, rawJson.BlockID, rawJson.blockId),
            SegmentID: pick(structured?.SegmentID, rawJson.SegmentID, rawJson.segmentId, cleanedAnchorKey),
            SheetID: pick(structured?.SheetID, rawJson.SheetID, rawJson.sheetId),
            Range: pick(structured?.Range, rawJson.Range, rawJson.range),
            SlideID: pick(structured?.SlideID, rawJson.SlideID, rawJson.slideId),
            RegionID: pick(structured?.RegionID, rawJson.RegionID, rawJson.regionId)
        };
    }

    private parseVisualReviewAnchor(
        domain: 'diagram' | 'workflow',
        rawAnchorMetadata?: string | null,
        quote?: string,
        rawAnchorKey?: string | null
    ): VisualReviewAnchor | null {
        if (rawAnchorKey && rawAnchorKey.trim()) {
            const verifiedFromKey = DecodeAndVerifyDiagramDocBlockAnchor(rawAnchorKey, rawAnchorMetadata);
            if (verifiedFromKey) {
                return quote && !verifiedFromKey.Quote ? { ...verifiedFromKey, Quote: quote } : verifiedFromKey;
            }
        }
        if (!rawAnchorMetadata || !rawAnchorMetadata.trim()) {
            return null;
        }
        try {
            const parsed = JSON.parse(rawAnchorMetadata) as Record<string, unknown>;
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                const anchorKey = typeof parsed['AnchorKey'] === 'string' ? parsed['AnchorKey'] : null;
                if (anchorKey) {
                    const verified = DecodeAndVerifyDiagramDocBlockAnchor(anchorKey, rawAnchorMetadata);
                    if (verified) return verified;
                }
                const pageId =
                    typeof parsed['PageID'] === 'string'
                        ? parsed['PageID']
                        : typeof parsed['pageId'] === 'string'
                          ? parsed['pageId']
                          : domain === 'workflow'
                            ? 'flow'
                            : 'page';
                const rawKind = typeof parsed['Kind'] === 'string' ? parsed['Kind'] : typeof parsed['kind'] === 'string' ? parsed['kind'] : 'node';
                const kind =
                    rawKind === 'edge' || rawKind === 'group' || rawKind === 'annotation' || rawKind === 'canvas'
                        ? rawKind
                        : 'node';
                const elementId =
                    typeof parsed['ElementID'] === 'string'
                        ? parsed['ElementID']
                        : typeof parsed['elementId'] === 'string'
                          ? parsed['elementId']
                          : undefined;
                if (kind === 'canvas') {
                    const pt = (parsed['Point'] ?? parsed['point']) as { X?: number; Y?: number } | undefined;
                    if (pt && typeof pt.X === 'number' && typeof pt.Y === 'number') {
                        return { Domain: domain, PageID: pageId, Kind: 'canvas', Point: { X: pt.X, Y: pt.Y }, ...(quote ? { Quote: quote } : {}) };
                    }
                } else if (elementId) {
                    return { Domain: domain, PageID: pageId, Kind: kind, ElementID: elementId, ...(quote ? { Quote: quote } : {}) };
                }
            }
        } catch {
            // Fall through to tuple check
        }
        return DecodeAndVerifyDiagramDocBlockAnchor(rawAnchorMetadata, null);
    }

    private async resolveSuggestionDomain(
        provider: IMetadataProvider,
        user: UserInfo,
        artifactId: string,
        rawAnchorMetadata?: string | null
    ): Promise<'document' | 'spreadsheet' | 'slides' | 'diagram' | 'workflow'> {
        if (rawAnchorMetadata) {
            const decodedVisual = DecodeAndVerifyDiagramDocBlockAnchor(rawAnchorMetadata, null);
            if (decodedVisual) {
                return decodedVisual.Domain;
            }
            const parsedAnchor = this.parseSuggestionAnchorFields(rawAnchorMetadata);
            if (parsedAnchor.SheetID || parsedAnchor.Range) {
                return 'spreadsheet';
            }
            if (parsedAnchor.SlideID || parsedAnchor.RegionID) {
                return 'slides';
            }
        }
        try {
            const rv = RunView.FromMetadataProvider(provider);
            const artRes = await rv.RunView<{ Type?: string | null; TypeID?: string | null }>(
                {
                    EntityName: 'MJ: Artifacts',
                    ExtraFilter: `ID='${EscapeSQLString(artifactId)}'`,
                    Fields: ['ID', 'Type', 'TypeID'],
                    MaxRows: 1,
                    SkipTotalRowCount: true,
                    ResultType: 'simple'
                },
                user
            );
            const artRow = artRes.Results?.[0];
            if (artRow?.TypeID || artRow?.Type) {
                const kindRes = await ResolveArtifactRoomKind({
                    TypeID: artRow.TypeID,
                    TypeName: artRow.Type,
                    Provider: provider,
                    ContextUser: user,
                    ReloadOnMiss: false
                });
                if (kindRes.Ok && (kindRes.RoomKind === 'diagram' || kindRes.RoomKind === 'workflow')) {
                    return kindRes.RoomKind;
                }
            }
            const resolved = ResolvePresenceDomain(artRow?.Type ?? undefined);
            if (resolved === 'spreadsheet' || resolved === 'slides' || resolved === 'document') {
                return resolved;
            }
        } catch {
            // Default to document domain when artifact type lookup is unavailable.
        }
        return 'document';
    }

    private slugifyHeadingText(text: string | undefined): string {
        return (text ?? '')
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-|-$/g, '') || 'section';
    }

    private resolveCanonicalDocumentBlockAndSlice(
        currentContent: string | undefined,
        rawBlockOrSegmentId: string | undefined,
        anchorQuote: string
    ): { BlockID: string | undefined; OriginalSlice: string } {
        if (!currentContent) {
            return { BlockID: rawBlockOrSegmentId, OriginalSlice: anchorQuote };
        }
        const blocks = new DocumentToolLibrary().ParseLogicalBlocks(currentContent);
        const matchBlock = (): ParsedMarkdownLogicalBlock | undefined => {
            if (rawBlockOrSegmentId) {
                const direct = blocks.find((b) => b.blockId === rawBlockOrSegmentId);
                if (direct) {
                    return direct;
                }

                // 1. Deterministically map browser SegmentIDs (`paragraph-3`, `heading-1-title`, etc.)
                // via `ParseDocumentSegments` line ranges and block kinds (F-3).
                const browserSegments = ParseDocumentSegments(currentContent);
                const exactSeg = browserSegments.find((s) => s.SegmentID === rawBlockOrSegmentId);
                if (exactSeg) {
                    const exactLineKind = blocks.find(
                        (b) => b.startLine === exactSeg.StartLine && b.kind === exactSeg.BlockKind
                    );
                    if (exactLineKind) {
                        return exactLineKind;
                    }
                    const overlapping = blocks.filter(
                        (b) => b.startLine <= exactSeg.EndLine && b.endLine >= exactSeg.StartLine
                    );
                    if (overlapping.length === 1) {
                        return overlapping[0];
                    }
                    if (overlapping.length > 1) {
                        if (anchorQuote) {
                            const quoteOverlap = overlapping.filter(
                                (b) => ResolveRenderedMarkdownQuoteToRawSlice(b.rawMarkdown, anchorQuote) !== null
                            );
                            if (quoteOverlap.length === 1) {
                                return quoteOverlap[0];
                            }
                        }
                        const sameKindOverlap = overlapping.filter((b) => b.kind === exactSeg.BlockKind);
                        if (sameKindOverlap.length === 1) {
                            return sameKindOverlap[0];
                        }
                        return overlapping.find((b) => b.startLine === exactSeg.StartLine) ?? overlapping[0];
                    }
                }

                // 2. Fallback to parsed `<kind>-<startLine>[-<slug>]` browser segment identifiers.
                const parsedSegId = ParseBrowserDocumentSegmentId(rawBlockOrSegmentId);
                if (parsedSegId) {
                    const byLineAndKind = blocks.find(
                        (b) => b.kind === parsedSegId.Kind && b.startLine === parsedSegId.StartLine
                    );
                    if (byLineAndKind) {
                        return byLineAndKind;
                    }
                    const coveringSameKind = blocks.filter(
                        (b) =>
                            b.kind === parsedSegId.Kind &&
                            b.startLine <= parsedSegId.StartLine &&
                            b.endLine >= parsedSegId.StartLine
                    );
                    if (coveringSameKind.length === 1) {
                        return coveringSameKind[0];
                    }
                    if (parsedSegId.Kind === 'heading' && parsedSegId.Slug) {
                        const slugMatches = blocks.filter(
                            (b) => b.kind === 'heading' && this.slugifyHeadingText(b.headingText) === parsedSegId.Slug
                        );
                        if (slugMatches.length === 1) {
                            return slugMatches[0];
                        }
                    }
                }
            }

            // 3. When no direct server block ID matched (or no block ID was supplied), fall back to
            // unique quote match across blocks using raw or rendered-Markdown matching.
            const isExplicitServerBlkId = Boolean(rawBlockOrSegmentId && /^blk-\d+$/i.test(rawBlockOrSegmentId));
            if (anchorQuote && !isExplicitServerBlkId) {
                const rawMatches = blocks.filter((b) => b.rawMarkdown.includes(anchorQuote));
                if (rawMatches.length === 1) {
                    return rawMatches[0];
                }
                const renderedMatches = blocks.filter(
                    (b) => ResolveRenderedMarkdownQuoteToRawSlice(b.rawMarkdown, anchorQuote) !== null
                );
                if (renderedMatches.length === 1) {
                    return renderedMatches[0];
                }
            }
            return undefined;
        };

        const resolved = matchBlock();
        if (!resolved) {
            return { BlockID: rawBlockOrSegmentId, OriginalSlice: anchorQuote };
        }
        const rawSlice = anchorQuote
            ? (ResolveRenderedMarkdownQuoteToRawSlice(resolved.rawMarkdown, anchorQuote) ?? anchorQuote)
            : '';
        return {
            BlockID: resolved.blockId,
            OriginalSlice: rawSlice
        };
    }

    private buildStructuredSuggestionRecord(
        domain: 'document' | 'spreadsheet' | 'slides' | 'diagram' | 'workflow',
        user: UserInfo,
        params: {
            artifactId: string;
            currentContent?: string;
            anchorQuote: string;
            proposedReplacement: string;
            rationale: string;
            agentName: string;
            rawAnchorMetadata?: string | null;
            rawAnchorKey?: string | null;
        }
    ): Record<string, ArtifactJsonValue> {
        if (domain === 'diagram' || domain === 'workflow') {
            const anchor: VisualReviewAnchor = this.parseVisualReviewAnchor(
                domain,
                params.rawAnchorMetadata,
                params.anchorQuote,
                params.rawAnchorKey
            ) ?? {
                Domain: domain,
                PageID: domain === 'workflow' ? 'flow' : 'page',
                Kind: 'node',
                ElementID: 'root',
                Quote: params.anchorQuote
            };
            return BuildVisualSuggestionRecord({
                Domain: domain,
                ArtifactID: params.artifactId,
                Anchor: anchor,
                OriginalSlice: params.anchorQuote,
                ProposedReplacement: params.proposedReplacement,
                Rationale: params.rationale,
                AuthorName: params.agentName,
                AuthorUserID: user.ID,
                ...(params.currentContent
                    ? {
                          ExpectedRevisionHash: ComputeSuggestionTargetHash(domain, params.currentContent, {
                              Anchor: anchor,
                              ProposedReplacement: params.proposedReplacement,
                              OriginalSlice: params.anchorQuote
                          })
                      }
                    : {})
            });
        }
        const parsedAnchor = this.parseSuggestionAnchorFields(params.rawAnchorMetadata, params.rawAnchorKey);
        const rawBlockId = parsedAnchor.BlockID ?? parsedAnchor.SegmentID;
        const resolvedDocTarget =
            domain === 'document'
                ? this.resolveCanonicalDocumentBlockAndSlice(params.currentContent, rawBlockId, params.anchorQuote)
                : { BlockID: rawBlockId, OriginalSlice: params.anchorQuote };
        const canonicalBlockId = resolvedDocTarget.BlockID;
        const effectiveOriginalSlice = resolvedDocTarget.OriginalSlice;
        const sheetId = parsedAnchor.SheetID;
        const range = parsedAnchor.Range;
        const slideId = parsedAnchor.SlideID;
        const regionId = parsedAnchor.RegionID;

        const anchor: Record<string, ArtifactJsonValue> = {
            domain,
            quote: params.anchorQuote
        };
        if (canonicalBlockId) {
            anchor['blockId'] = canonicalBlockId;
        }
        if (sheetId) {
            anchor['sheetId'] = sheetId;
        }
        if (range) {
            anchor['range'] = range;
        }
        if (slideId) {
            anchor['slideId'] = slideId;
        }
        if (regionId) {
            anchor['regionId'] = regionId;
        }

        const record: Record<string, ArtifactJsonValue> = {
            SuggestionID: randomUUID(),
            Domain: domain,
            ArtifactID: params.artifactId,
            Anchor: anchor,
            OriginalSlice: effectiveOriginalSlice,
            ProposedReplacement: params.proposedReplacement,
            Rationale: params.rationale,
            AuthorName: params.agentName,
            AuthorUserID: user.ID,
            CreatedAt: new Date().toISOString(),
            Status: 'Pending'
        };
        if (domain === 'document') {
            const displayBlockId = parsedAnchor.BlockID ?? canonicalBlockId;
            if (displayBlockId) {
                record['BlockID'] = displayBlockId;
            }
            record['OriginalMarkdown'] = effectiveOriginalSlice;
            record['ProposedMarkdown'] = params.proposedReplacement;
            if (params.currentContent) {
                record['ExpectedRevisionHash'] = ComputeSuggestionTargetHash('text', params.currentContent, {
                    Anchor: canonicalBlockId ? { Domain: 'document', BlockID: canonicalBlockId } : null,
                    OriginalSlice: effectiveOriginalSlice,
                    ProposedReplacement: params.proposedReplacement
                });
            }
        } else if (domain === 'spreadsheet') {
            if (sheetId) {
                record['SheetID'] = sheetId;
            }
            if (range) {
                record['Range'] = range;
            }
            record['ProposedValue'] = params.proposedReplacement;
            record['CurrentDisplayValue'] = params.anchorQuote;
            record['IsAgent'] = true;
        } else if (domain === 'slides') {
            if (slideId) {
                record['SlideID'] = slideId;
            }
            if (regionId) {
                record['RegionID'] = regionId;
            }
            record['OriginalText'] = params.anchorQuote;
            record['SuggestedText'] = params.proposedReplacement;
        }
        return record;
    }

    /**
     * Proposes a pending artifact suggestion via `ArtifactCollaborationServer.ApplyServerSuggestionProposal`
     * under the room's serialized lock (§2.6). Authorizes the `'propose'` action (`CanRead`, active non-guest)
     * so both editors and read-only commenters can propose suggestions without mutating immutable saved versions.
     */
    @RefuseScopeLimitedPrincipals()
    @Mutation(() => ProposeArtifactSuggestionOutput)
    public async ProposeArtifactSuggestion(
        @Arg('artifactId', () => String) artifactId: string,
        @Arg('proposedReplacement', () => String) proposedReplacement: string,
        @Ctx() context: AppContext,
        @Arg('suggestionId', () => String, { nullable: true }) suggestionId?: string,
        @Arg('anchorJson', () => String, { nullable: true }) anchorJson?: string,
        @Arg('originalSlice', () => String, { nullable: true }) originalSlice?: string,
        @Arg('rationale', () => String, { nullable: true }) rationale?: string,
        @Arg('expectedRevisionHash', () => String, { nullable: true }) expectedRevisionHash?: string,
        @Arg('operationsJson', () => String, { nullable: true }) operationsJson?: string
    ): Promise<ProposeArtifactSuggestionOutput> {
        const user = this.GetUserFromPayload(context.userPayload) ?? context.userPayload?.userRecord;
        const provider = this.resolveProvider(context);
        const normalizedArtifactId = (artifactId ?? '').trim();
        const trimmedReplacement = typeof proposedReplacement === 'string' ? proposedReplacement.trim() : '';
        const trimmedOperationsJson = typeof operationsJson === 'string' ? operationsJson.trim() : '';

        if (!normalizedArtifactId || (!trimmedReplacement && !trimmedOperationsJson)) {
            return {
                Success: false,
                ErrorCode: 'INVALID_CONTENT',
                ErrorMessage: 'artifactId and proposedReplacement (or operationsJson) are required.'
            };
        }

        await this.CheckAPIKeyScopeAuthorization('artifact:comment', normalizedArtifactId, context.userPayload);

        const auth = await AuthorizeVisualReviewAction({
            Provider: provider,
            User: user,
            ArtifactID: normalizedArtifactId,
            Action: 'propose'
        });
        if (!auth.Allowed || !user) {
            return {
                Success: false,
                ErrorCode: 'LOCK_VIOLATION',
                ErrorMessage: auth.Reason || 'Permission denied: cannot propose suggestions on this artifact.'
            };
        }

        const parsedAnchor = this.parseProposalJsonObject(anchorJson);
        if (!parsedAnchor.Ok) {
            return { Success: false, ErrorCode: 'INVALID_CONTENT', ErrorMessage: parsedAnchor.Error };
        }
        const parsedOperations = this.parseProposalOperationsArray(trimmedOperationsJson);
        if (!parsedOperations.Ok) {
            return { Success: false, ErrorCode: 'INVALID_CONTENT', ErrorMessage: parsedOperations.Error };
        }

        const domain = await this.resolveSuggestionDomain(provider, user, normalizedArtifactId, anchorJson);
        const record = this.buildUserProposalSuggestionRecord({
            domain,
            artifactId: normalizedArtifactId,
            user,
            suggestionId,
            anchor: parsedAnchor.Value,
            originalSlice,
            proposedReplacement: trimmedReplacement ? proposedReplacement : trimmedOperationsJson,
            rationale,
            expectedRevisionHash,
            operations: parsedOperations.Value
        });

        const result = await ArtifactCollaborationServer.Instance.ApplyServerSuggestionProposal({
            ArtifactID: normalizedArtifactId,
            SuggestionRecord: record,
            User: user,
            Provider: provider
        });
        return {
            Success: result.Success,
            SuggestionID: result.SuggestionID,
            ErrorCode: result.Success ? undefined : 'INVALID_CONTENT',
            ErrorMessage: result.ErrorMessage,
            VersionID: result.VersionID,
            VersionNumber: result.VersionNumber
        };
    }

    private parseProposalJsonObject(
        rawJson?: string | null
    ): { Ok: boolean; Value: Record<string, ArtifactJsonValue> | null; Error?: string } {
        const trimmed = typeof rawJson === 'string' ? rawJson.trim() : '';
        if (!trimmed) {
            return { Ok: true, Value: null };
        }
        try {
            const parsed = JSON.parse(trimmed) as ArtifactJsonValue;
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                return { Ok: false, Value: null, Error: 'anchorJson must be a JSON object.' };
            }
            return { Ok: true, Value: parsed as Record<string, ArtifactJsonValue> };
        } catch {
            return { Ok: false, Value: null, Error: 'anchorJson is not valid JSON.' };
        }
    }

    private parseProposalOperationsArray(
        rawJson: string
    ): { Ok: boolean; Value: ArtifactJsonValue[] | null; Error?: string } {
        if (!rawJson) {
            return { Ok: true, Value: null };
        }
        try {
            const parsed = JSON.parse(rawJson) as ArtifactJsonValue;
            if (!Array.isArray(parsed) || parsed.length === 0) {
                return { Ok: false, Value: null, Error: 'operationsJson must be a non-empty JSON array.' };
            }
            return { Ok: true, Value: parsed };
        } catch {
            return { Ok: false, Value: null, Error: 'operationsJson is not valid JSON.' };
        }
    }

    private buildUserProposalSuggestionRecord(params: {
        domain: 'document' | 'spreadsheet' | 'slides' | 'diagram' | 'workflow';
        artifactId: string;
        user: UserInfo;
        suggestionId?: string;
        anchor: Record<string, ArtifactJsonValue> | null;
        originalSlice?: string;
        proposedReplacement: string;
        rationale?: string;
        expectedRevisionHash?: string;
        operations: ArtifactJsonValue[] | null;
    }): Record<string, ArtifactJsonValue> {
        const resolvedId = params.suggestionId?.trim() || randomUUID();
        const anchorRecord: Record<string, ArtifactJsonValue> = params.anchor
            ? { ...params.anchor, domain: params.domain }
            : { domain: params.domain };
        const record: Record<string, ArtifactJsonValue> = {
            SuggestionID: resolvedId,
            Domain: params.domain,
            ArtifactID: params.artifactId,
            Anchor: anchorRecord,
            OriginalSlice: typeof params.originalSlice === 'string' ? params.originalSlice : '',
            ProposedReplacement: params.proposedReplacement,
            Rationale: typeof params.rationale === 'string' ? params.rationale : '',
            AuthorName: params.user.Name || params.user.Email || 'Reviewer',
            AuthorUserID: params.user.ID,
            CreatedAt: new Date().toISOString(),
            Status: 'Pending'
        };
        if (params.expectedRevisionHash?.trim()) {
            record['ExpectedRevisionHash'] = params.expectedRevisionHash.trim();
        }
        if (params.operations) {
            record['Operations'] = params.operations;
        }
        if (params.domain === 'document') {
            record['OriginalMarkdown'] = record['OriginalSlice'];
            record['ProposedMarkdown'] = params.proposedReplacement;
            const blockId = anchorRecord['blockId'] ?? anchorRecord['BlockID'];
            if (typeof blockId === 'string' && blockId.trim()) {
                record['BlockID'] = blockId.trim();
            }
        }
        return record;
    }

    /**
     * Atomically accepts or rejects a pending artifact suggestion via `ArtifactCollaborationServer`
     * inside the room's serialized mutation lock (§2.6). Rejects revoked users, Magic Link guests,
     * stale revisions, replay attempts, and non-visual Workflow mutations.
     */
    @RefuseScopeLimitedPrincipals()
    @Mutation(() => ReviewArtifactSuggestionOutput)
    public async ReviewArtifactSuggestion(
        @Arg('artifactId', () => String) artifactId: string,
        @Arg('suggestionId', () => String) suggestionId: string,
        @Arg('decision', () => String) decision: 'accept' | 'reject',
        @Ctx() context: AppContext,
        @Arg('expectedRevisionHash', () => String, { nullable: true }) expectedRevisionHash?: string,
        @Arg('proposedContent', () => String, { nullable: true }) proposedContent?: string,
        @Arg('reviewComment', () => String, { nullable: true }) reviewComment?: string
    ): Promise<ReviewArtifactSuggestionOutput> {
        const user = this.GetUserFromPayload(context.userPayload) ?? context.userPayload?.userRecord;
        const provider = this.resolveProvider(context);
        const normalizedArtifactId = (artifactId ?? '').trim();
        const normalizedSuggestionId = (suggestionId ?? '').trim();
        const normalizedDecision = decision === 'accept' ? 'accept' : decision === 'reject' ? 'reject' : null;

        if (!normalizedArtifactId || !normalizedSuggestionId || !normalizedDecision) {
            return {
                Success: false,
                ErrorCode: 'INVALID_CONTENT',
                ErrorMessage: 'artifactId, suggestionId, and decision ("accept" | "reject") are required.'
            };
        }

        await this.CheckAPIKeyScopeAuthorization('artifact:edit', normalizedArtifactId, context.userPayload);

        const auth = await AuthorizeVisualReviewAction({
            Provider: provider,
            User: user,
            ArtifactID: normalizedArtifactId,
            Action: 'review-suggestion'
        });
        if (!auth.Allowed || !user) {
            return {
                Success: false,
                ErrorCode: 'LOCK_VIOLATION',
                ErrorMessage: auth.Reason || 'Permission denied.'
            };
        }

        const result = await ArtifactCollaborationServer.Instance.ApplyServerReviewTransaction({
            ArtifactID: normalizedArtifactId,
            SuggestionID: normalizedSuggestionId,
            Decision: normalizedDecision,
            User: user,
            ExpectedRevisionHash: expectedRevisionHash,
            ProposedContent: proposedContent,
            ReviewComment: reviewComment,
            SaveVersion: true,
            Provider: provider
        });

        return {
            Success: result.Success,
            Status: result.Status,
            ErrorCode: result.ErrorCode,
            ErrorMessage: result.ErrorMessage,
            VersionSaved: result.VersionSaved,
            VersionSaveError: result.VersionSaveError,
            VersionID: result.VersionID,
            VersionNumber: result.VersionNumber,
            ReviewedAt: result.ReviewedAt
        };
    }

    /**
     * Authoritatively restores an artifact version by cloning its content/configuration into a new sequential
     * version marked with `MarkTrustedServerRestoreSave` and applying the restore state across active collaboration
     * rooms and peer replica nodes (`R9-2`).
     */
    @RefuseScopeLimitedPrincipals()
    @Mutation(() => RestoreArtifactVersionResultOutput)
    public async RestoreArtifactVersion(
        @Arg('artifactId', () => String) artifactId: string,
        @Arg('sourceVersionId', () => String) sourceVersionId: string,
        @Ctx() context: AppContext
    ): Promise<RestoreArtifactVersionResultOutput> {
        const user = this.GetUserFromPayload(context.userPayload) ?? context.userPayload?.userRecord;
        const provider = this.resolveProvider(context);
        const normalizedArtifactId = (artifactId ?? '').trim();
        const normalizedSourceVersionId = (sourceVersionId ?? '').trim();

        if (!user || !provider || !normalizedArtifactId || !normalizedSourceVersionId) {
            return {
                Success: false,
                ErrorMessage: 'Authenticated user, artifactId, and sourceVersionId are required.'
            };
        }
        if (user.IsMagicLinkAnonymous || user.MagicLinkScope) {
            return {
                Success: false,
                ErrorMessage: 'Magic Link sessions cannot restore artifact versions.'
            };
        }

        await this.CheckAPIKeyScopeAuthorization('artifact:edit', normalizedArtifactId, context.userPayload);

        const perms = await ArtifactPermissionEngine.Instance.ResolvePermissions(
            provider,
            normalizedArtifactId,
            user
        );
        if (!perms.CanEdit) {
            return {
                Success: false,
                ErrorMessage: 'Permission denied: Edit permission is required to restore an artifact version.'
            };
        }

        const sourceVersion = await provider.GetEntityObject<MJArtifactVersionEntity>('MJ: Artifact Versions', user);
        const loaded = await sourceVersion.Load(normalizedSourceVersionId);
        if (!loaded || !sourceVersion.IsSaved || !UUIDsEqual(sourceVersion.ArtifactID, normalizedArtifactId)) {
            return {
                Success: false,
                ErrorMessage: 'Source artifact version not found or does not belong to the specified artifact.'
            };
        }

        const rv = RunView.FromMetadataProvider(provider);
        let restoreTypeEntity: MJArtifactTypeEntity | null = null;
        let allRestoreTypes: ReadonlyArray<MJArtifactTypeEntity> = [];
        let isArtifactOwner = false;
        try {
            await ArtifactMetadataEngine.Instance.Config(false, user, provider);
            allRestoreTypes = ArtifactMetadataEngine.Instance.ArtifactTypes ?? [];
            const artMetaRes = await rv.RunView<{
                TypeID?: string | null;
                UserID?: string | null;
                DelegateEntityID?: string | null;
                DelegateRecordID?: string | null;
            }>(
                {
                    EntityName: 'MJ: Artifacts',
                    ExtraFilter: `ID='${EscapeSQLString(normalizedArtifactId)}'`,
                    Fields: ['TypeID', 'UserID', 'DelegateEntityID', 'DelegateRecordID'],
                    MaxRows: 1,
                    SkipTotalRowCount: true,
                    ResultType: 'simple'
                },
                user
            );
            const artMeta = artMetaRes.Success ? artMetaRes.Results?.[0] : undefined;
            const typeId = artMeta?.TypeID;
            if (typeId) {
                restoreTypeEntity = allRestoreTypes.find((t) => UUIDsEqual(t.ID, typeId)) ?? null;
            }
            isArtifactOwner = Boolean(
                artMeta?.UserID &&
                UUIDsEqual(artMeta.UserID, user.ID) &&
                !(artMeta.DelegateEntityID && artMeta.DelegateRecordID)
            );
        } catch {
            // Fall back safely when unit-test mocks omit artifact type metadata
        }

        const isFileMode = sourceVersion.ContentMode === 'File';
        let enrichedRestoredConfig: string | null | undefined;
        if (isFileMode) {
            enrichedRestoredConfig = sourceVersion.Configuration;
        } else {
            const sourceParsedConfig = ParseArtifactVersionConfiguration(sourceVersion.Configuration);
            const restorePolicy = ResolveArtifactTypeThumbnailPolicy(
                restoreTypeEntity,
                allRestoreTypes,
                restoreTypeEntity?.DriverClass ?? null
            );
            enrichedRestoredConfig = BuildArtifactVersionConfigurationWithPreview(
                sourceVersion.Configuration,
                sourceVersion.Content,
                restoreTypeEntity?.DriverClass ?? null,
                sourceVersion.Name ?? null,
                {
                    Policy: restorePolicy,
                    ArtifactType: restoreTypeEntity,
                    AllArtifactTypes: allRestoreTypes,
                    CapturedThumbnailDataUrl: sourceParsedConfig?.thumbnailDataUrl ?? null
                }
            );
        }

        const nextRestoredContent = sourceVersion.Content ?? '';
        const nextRestoredConfig = enrichedRestoredConfig ?? sourceVersion.Configuration ?? null;

        // B2 / R5 / R5-1: Verify restored content & configuration against latest persisted version,
        // persisted working state (YjsState decoded as SystemUser since UI roles have CanRead: false),
        // and any active collaboration room before saving (and on every conflict retry).
        const verifyRestoreLocks = async (): Promise<string | null> => {
            if (isArtifactOwner) {
                return null;
            }
            const systemActor = UserCache.Instance.GetSystemUser();
            if (!systemActor) {
                return 'Permission denied: unable to verify active artifact working-state locks before restore.';
            }
            const [latestForLockRes, wsForLockRes] = await Promise.all([
                rv.RunView<{
                    VersionNumber: number;
                    Content?: string | null;
                    Configuration?: string | null;
                }>(
                    {
                        EntityName: 'MJ: Artifact Versions',
                        ExtraFilter: `ArtifactID='${EscapeSQLString(normalizedArtifactId)}'`,
                        Fields: ['VersionNumber', 'Content', 'Configuration'],
                        OrderBy: 'VersionNumber DESC',
                        MaxRows: 1,
                        SkipTotalRowCount: true,
                        ResultType: 'simple'
                    },
                    user
                ),
                rv.RunView<{ ID?: string; YjsState?: string | Uint8Array | null }>(
                    {
                        EntityName: 'MJ: Artifact Working States',
                        ExtraFilter: `ArtifactID='${EscapeSQLString(normalizedArtifactId)}'`,
                        Fields: ['ID', 'ArtifactID', 'YjsState'],
                        IncludeBinaryFields: true,
                        MaxRows: 1,
                        SkipTotalRowCount: true,
                        ResultType: 'simple'
                    },
                    systemActor
                )
            ]);
            if (!latestForLockRes.Success) {
                return (
                    latestForLockRes.ErrorMessage ||
                    'Permission denied: unable to verify latest artifact version locks before restore.'
                );
            }
            if (!wsForLockRes.Success) {
                return (
                    wsForLockRes.ErrorMessage ||
                    'Permission denied: unable to verify active artifact working-state locks before restore.'
                );
            }

            const baselines: Array<{ content: string; configuration: string | null }> = [];
            const activeRoomBaseline = ArtifactCollaborationServer.Instance.GetActiveRoomLockBaseline(
                normalizedArtifactId,
                provider,
                user
            );
            if (activeRoomBaseline) {
                baselines.push({
                    content: activeRoomBaseline.Content,
                    configuration: activeRoomBaseline.Configuration
                });
            }
            const latestForLock = latestForLockRes.Results?.[0];
            if (latestForLock) {
                baselines.push({
                    content: latestForLock.Content ?? '',
                    configuration: latestForLock.Configuration ?? null
                });
            }
            const wsRow = wsForLockRes.Results?.[0];
            if (wsRow?.YjsState) {
                const wsContent = ArtifactCollaborationServer.Instance.DeserializeWorkingStateBytesToContent(wsRow.YjsState);
                if (wsContent.length > 0) {
                    baselines.push({
                        content: wsContent,
                        configuration: latestForLock?.Configuration ?? null
                    });
                }
            }

            for (const baseline of baselines) {
                const lockCheck = ValidateArtifactContentMutationAgainstLocks(
                    baseline.content,
                    nextRestoredContent,
                    user.ID,
                    false,
                    {
                        currentConfiguration: baseline.configuration,
                        nextConfiguration: nextRestoredConfig
                    }
                );
                if (!lockCheck.Allowed) {
                    return (
                        lockCheck.Reason ||
                        'Permission denied: restoring this version would modify or remove locked content owned by another user.'
                    );
                }
            }
            return null;
        };

        let restoredVer: MJArtifactVersionEntity | null = null;
        let nextVersionNumber = 0;
        let lastErrorMessage = 'Failed to save restored artifact version.';

        for (let attempt = 0; attempt < MAX_RESTORE_VERSION_CONFLICT_RETRIES; attempt++) {
            const lockDenialReason = await verifyRestoreLocks();
            if (lockDenialReason) {
                return {
                    Success: false,
                    ErrorMessage: lockDenialReason
                };
            }

            const rvRes = await rv.RunView<{ VersionNumber: number }>(
                {
                    EntityName: 'MJ: Artifact Versions',
                    ExtraFilter: `ArtifactID='${EscapeSQLString(normalizedArtifactId)}'`,
                    Fields: ['VersionNumber'],
                    OrderBy: 'VersionNumber DESC',
                    MaxRows: 1,
                    SkipTotalRowCount: true,
                    ResultType: 'simple'
                },
                user
            );
            const maxVersion =
                rvRes.Success && rvRes.Results && rvRes.Results.length > 0 && typeof rvRes.Results[0]?.VersionNumber === 'number'
                    ? rvRes.Results[0].VersionNumber
                    : sourceVersion.VersionNumber;
            nextVersionNumber = maxVersion + 1 + (attempt > 0 ? attempt : 0);

            const candidateVer = await provider.GetEntityObject<MJArtifactVersionEntity>('MJ: Artifact Versions', user);
            candidateVer.NewRecord();
            candidateVer.ArtifactID = normalizedArtifactId;
            candidateVer.UserID = user.ID;
            candidateVer.VersionNumber = nextVersionNumber;
            candidateVer.Name = sourceVersion.Name;
            candidateVer.Description = `Restored from v${sourceVersion.VersionNumber}`;
            candidateVer.Comments = `Restored from v${sourceVersion.VersionNumber}`;
            candidateVer.ContentMode = sourceVersion.ContentMode;
            candidateVer.FileID = sourceVersion.FileID;
            candidateVer.MimeType = sourceVersion.MimeType;
            candidateVer.FileName = sourceVersion.FileName;
            candidateVer.ContentSizeBytes = sourceVersion.ContentSizeBytes;
            candidateVer.ContentHash = sourceVersion.ContentHash;
            candidateVer.Content = sourceVersion.Content;
            if (enrichedRestoredConfig !== null && enrichedRestoredConfig !== undefined) {
                candidateVer.Configuration = enrichedRestoredConfig;
            }

            MarkTrustedServerRestoreSave(candidateVer);
            const saved = await candidateVer.Save();
            if (saved) {
                restoredVer = candidateVer;
                break;
            }
            const errMsg = candidateVer.LatestResult?.CompleteMessage || 'Failed to save restored artifact version.';
            lastErrorMessage = errMsg;
            // A concurrent save that took this version number is a unique violation, reported in
            // the result's typed ConstraintViolation (its message is a caller-facing sentence, not
            // the driver's text). The text match covers refusals from validation code, whose wording
            // it was written for.
            const looksLikeVersionConflict =
                IsUniqueViolation(candidateVer.LatestResult) || /duplicate|unique|conflict|versionnumber/i.test(errMsg);
            if (!looksLikeVersionConflict) {
                break;
            }
        }

        if (!restoredVer) {
            return {
                Success: false,
                ErrorMessage: lastErrorMessage
            };
        }

        if (!isFileMode) {
            await ArtifactCollaborationServer.Instance.RestoreToSavedVersion(
                normalizedArtifactId,
                {
                    ID: restoredVer.ID,
                    VersionNumber: nextVersionNumber,
                    Content: restoredVer.Content,
                    Configuration: restoredVer.Configuration,
                    UserID: user.ID
                },
                user,
                provider
            );
        }

        return {
            Success: true,
            VersionID: restoredVer.ID,
            VersionNumber: nextVersionNumber
        };
    }

    private async authorizeLivingReportArtifact(
        artifactId: string,
        mode: 'read' | 'edit',
        context: AppContext | undefined,
    ): Promise<{
        User?: UserInfo;
        Provider?: IMetadataProvider;
        ArtifactID: string;
        Perms?: ResolvedArtifactPermissions;
        ErrorMessage?: string;
    }> {
        const user = this.GetUserFromPayload(context?.userPayload);
        if (!user || user.IsMagicLinkAnonymous || user.MagicLinkScope) {
            return {
                ArtifactID: artifactId,
                ErrorMessage: user
                    ? 'Magic Link sessions cannot manage Living Reports.'
                    : 'Authentication required.',
            };
        }
        const normalizedId = (artifactId ?? '').trim();
        if (!normalizedId || !IsValidUUID(normalizedId)) {
            return {
                ArtifactID: normalizedId,
                ErrorMessage: 'A valid artifactId UUID is required.',
            };
        }
        const requiredScope = mode === 'edit' ? 'artifact:edit' : 'artifact:read';
        await this.CheckAPIKeyScopeAuthorization(requiredScope, normalizedId, context?.userPayload);

        const provider = this.resolveProvider(context ?? ({} as AppContext));
        const perms = await ArtifactPermissionEngine.Instance.ResolvePermissions(provider, normalizedId, user);
        const allowed = mode === 'edit' ? perms.CanEdit : perms.CanRead;
        if (!allowed) {
            return {
                ArtifactID: normalizedId,
                ErrorMessage:
                    mode === 'edit'
                        ? 'Permission denied: edit access is required to manage Living Reports on this artifact.'
                        : 'Access denied.',
            };
        }
        return {
            User: user,
            Provider: provider,
            ArtifactID: normalizedId,
            Perms: perms,
        };
    }

    private async resolveLivingReportActionContext(systemActor: UserInfo): Promise<{
        JobTypeID: string;
        ActionID: string;
        AllowedActionIDs: ReadonlyArray<string>;
        ParamIDs: LivingReportParamIds;
        ArtifactParamIDSet: ReadonlySet<string>;
        ForceSaveParamIDSet: ReadonlySet<string>;
    }> {
        await Promise.all([
            ActionEngineServer.Instance.Config(false, systemActor),
            SchedulingEngineBase.Instance.Config(false, systemActor),
        ]);
        const jobTypeId =
            SchedulingEngineBase.Instance.GetJobTypeByDriverClass('ActionScheduledJobDriver')?.ID ??
            ACTION_SCHEDULED_JOB_TYPE_ID;

        const actions = ActionEngineServer.Instance.Actions ?? [];
        const matchedAction = actions.find(
            (a) =>
                (a.DriverClass ?? '').trim() === LIVING_REPORT_ACTION_DRIVER_CLASS ||
                UUIDsEqual(a.ID, LIVING_REPORT_DEFAULT_ACTION_ID),
        );
        const actionId = matchedAction?.ID ?? LIVING_REPORT_DEFAULT_ACTION_ID;
        const allowedActionIds = Array.from(
            new Set([actionId, LIVING_REPORT_DEFAULT_ACTION_ID].map((id) => id.toLowerCase())),
        );

        const params = (ActionEngineServer.Instance.ActionParams ?? []).filter((p) =>
            UUIDsEqual(p.ActionID, actionId),
        );
        const findParamId = (name: string, fallback?: string): string | undefined =>
            params.find((p) => (p.Name ?? '').trim().toLowerCase() === name.toLowerCase())?.ID ?? fallback;

        const artifactParamId = findParamId('ArtifactID', LIVING_REPORT_FALLBACK_PARAM_IDS.ArtifactID)!;
        const freezeParamId = findParamId(
            'FreezeRefreshedBlocks',
            LIVING_REPORT_FALLBACK_PARAM_IDS.FreezeRefreshedBlocks,
        );
        const forceRefreshFrozenParamId = findParamId(
            'ForceRefreshFrozen',
            LIVING_REPORT_FALLBACK_PARAM_IDS.ForceRefreshFrozen,
        );
        const forceSaveParamId = findParamId(
            'ForceSaveIfUnchanged',
            LIVING_REPORT_FALLBACK_PARAM_IDS.ForceSaveIfUnchanged,
        );

        const artifactParamIdSet = new Set(
            [artifactParamId, LIVING_REPORT_FALLBACK_PARAM_IDS.ArtifactID].map((id) => id.toLowerCase()),
        );
        const forceSaveParamIdSet = new Set(
            [forceSaveParamId, LIVING_REPORT_FALLBACK_PARAM_IDS.ForceSaveIfUnchanged]
                .filter((id): id is string => Boolean(id))
                .map((id) => id.toLowerCase()),
        );

        return {
            JobTypeID: jobTypeId,
            ActionID: actionId,
            AllowedActionIDs: allowedActionIds,
            ParamIDs: {
                ArtifactID: artifactParamId,
                FreezeRefreshedBlocks: freezeParamId,
                ForceRefreshFrozen: forceRefreshFrozenParamId,
                ForceSaveIfUnchanged: forceSaveParamId,
            },
            ArtifactParamIDSet: artifactParamIdSet,
            ForceSaveParamIDSet: forceSaveParamIdSet,
        };
    }

    private async findLivingReportJobsForArtifact(
        provider: IMetadataProvider,
        systemActor: UserInfo,
        artifactId: string,
        actionCtx: Awaited<ReturnType<DocumentCollaborationResolver['resolveLivingReportActionContext']>>,
    ): Promise<Array<{
        ID: string;
        Name: string;
        CronExpression: string;
        Timezone: string;
        Status: MJScheduledJobEntity['Status'];
        OwnerUserID: string | null;
        LastRunAt: Date | string | null;
        NextRunAt: Date | string | null;
        RunCount: number;
        SuccessCount: number;
        FailureCount: number;
        ForceSaveIfUnchanged: boolean;
    }>> {
        const rv = RunView.FromMetadataProvider(provider);
        const jobsRes = await rv.RunView<{
            ID: string;
            Name: string;
            CronExpression: string;
            Timezone: string;
            Status: MJScheduledJobEntity['Status'];
            Configuration: string | null;
            OwnerUserID: string | null;
            LastRunAt: Date | string | null;
            NextRunAt: Date | string | null;
            RunCount: number;
            SuccessCount: number;
            FailureCount: number;
        }>(
            {
                EntityName: 'MJ: Scheduled Jobs',
                ExtraFilter: `JobTypeID='${EscapeSQLString(actionCtx.JobTypeID)}' AND Status IN ('Active', 'Disabled', 'Paused') AND Configuration LIKE '%${EscapeSQLString(artifactId)}%'`,
                Fields: [
                    'ID',
                    'Name',
                    'CronExpression',
                    'Timezone',
                    'Status',
                    'Configuration',
                    'OwnerUserID',
                    'LastRunAt',
                    'NextRunAt',
                    'RunCount',
                    'SuccessCount',
                    'FailureCount',
                ],
                OrderBy: '__mj_UpdatedAt DESC',
                ResultType: 'simple',
            },
            systemActor,
        );
        if (!jobsRes.Success || !jobsRes.Results) {
            return [];
        }

        const matched: Array<{
            ID: string;
            Name: string;
            CronExpression: string;
            Timezone: string;
            Status: MJScheduledJobEntity['Status'];
            OwnerUserID: string | null;
            LastRunAt: Date | string | null;
            NextRunAt: Date | string | null;
            RunCount: number;
            SuccessCount: number;
            FailureCount: number;
            ForceSaveIfUnchanged: boolean;
        }> = [];
        for (const row of jobsRes.Results) {
            const parsed = ParseLivingReportJobConfiguration(
                row.Configuration,
                actionCtx.ArtifactParamIDSet,
                actionCtx.AllowedActionIDs,
                actionCtx.ForceSaveParamIDSet,
            );
            if (!parsed || parsed.HasNonStaticParams || !UUIDsEqual(parsed.ArtifactID, artifactId)) {
                continue;
            }
            matched.push({
                ID: row.ID,
                Name: row.Name,
                CronExpression: row.CronExpression,
                Timezone: row.Timezone,
                Status: row.Status,
                OwnerUserID: row.OwnerUserID ?? null,
                LastRunAt: row.LastRunAt ?? null,
                NextRunAt: row.NextRunAt ?? null,
                RunCount: Number(row.RunCount ?? 0),
                SuccessCount: Number(row.SuccessCount ?? 0),
                FailureCount: Number(row.FailureCount ?? 0),
                ForceSaveIfUnchanged: parsed.ForceSaveIfUnchanged,
            });
        }
        return matched;
    }

    private toIsoTimestamp(value: Date | string | null | undefined): string | undefined {
        if (!value) {
            return undefined;
        }
        if (value instanceof Date) {
            return Number.isNaN(value.getTime()) ? undefined : value.toISOString();
        }
        const parsed = new Date(value);
        return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
    }

    private formatLivingReportScheduleItem(row: {
        ID: string;
        Name: string;
        CronExpression: string;
        Timezone: string;
        Status: MJScheduledJobEntity['Status'];
        ForceSaveIfUnchanged: boolean;
        LastRunAt: Date | string | null;
        NextRunAt: Date | string | null;
        RunCount: number;
        SuccessCount: number;
        FailureCount: number;
        IsCallerScheduleOwner: boolean;
        CanDelete: boolean;
    }): LivingReportScheduleItem {
        return {
            ScheduleID: row.ID,
            Name: row.Name,
            CronExpression: row.CronExpression,
            Timezone: row.Timezone,
            Status: row.Status,
            Enabled: row.Status === 'Active',
            ForceSaveIfUnchanged: row.ForceSaveIfUnchanged,
            LastRunAt: this.toIsoTimestamp(row.LastRunAt),
            NextRunAt: this.toIsoTimestamp(row.NextRunAt),
            RunCount: row.RunCount,
            SuccessCount: row.SuccessCount,
            FailureCount: row.FailureCount,
            IsCallerScheduleOwner: row.IsCallerScheduleOwner,
            CanDelete: row.CanDelete,
        };
    }

    /**
     * Re-evaluates all live data blocks, tables, and formulas inside an editable Document, Slide Deck, or
     * Spreadsheet under the caller's permissions and saves a new version checkpoint when changes are detected.
     * Enforces `FreezeRefreshedBlocks: false` unconditionally to preserve the interactive human freeze gate.
     */
    @Mutation(() => RefreshLivingArtifactOutput)
    async RefreshLivingArtifact(
        @Arg('artifactId', () => String) artifactId: string,
        @Arg('versionComments', () => String, { nullable: true }) versionComments?: string,
        @Arg('forceSaveIfUnchanged', () => Boolean, { nullable: true }) forceSaveIfUnchanged?: boolean,
        @Ctx() context?: AppContext,
    ): Promise<RefreshLivingArtifactOutput> {
        const auth = await this.authorizeLivingReportArtifact(artifactId, 'edit', context);
        if (auth.ErrorMessage || !auth.User || !auth.Provider || !auth.Perms) {
            return {
                Success: false,
                Changed: false,
                SavedNewVersion: false,
                ErrorMessage: auth.ErrorMessage || 'Authorization failed.',
            };
        }

        const sanitizedComments =
            typeof versionComments === 'string' && versionComments.trim().length > 0
                ? versionComments.trim().slice(0, 500)
                : 'Manual Living Report refresh';

        const outcome = await GovernedArtifactService.Instance.RefreshAndSnapshotArtifact({
            provider: auth.Provider,
            contextUser: auth.User,
            artifactId: auth.ArtifactID,
            freezeRefreshedBlocks: false,
            forceRefreshFrozen: false,
            forceSaveIfUnchanged: Boolean(forceSaveIfUnchanged),
            versionComments: sanitizedComments,
        });

        if (!outcome.success) {
            return {
                Success: false,
                Changed: false,
                SavedNewVersion: false,
                ErrorMessage: outcome.errorMessage || outcome.message,
            };
        }

        const savedNewVersion = outcome.resultCode === 'SUCCESS' && Boolean(outcome.newVersionId);
        return {
            Success: true,
            Changed: outcome.changed,
            SavedNewVersion: savedNewVersion,
            ArtifactVersionID: outcome.newVersionId ?? outcome.versionId,
            VersionNumber: outcome.newVersionNumber ?? outcome.versionNumber,
            DiffSummary: outcome.diffSummary ?? outcome.message,
            HighlightLines: outcome.highlightLines ?? [],
        };
    }

    /**
     * Returns the caller's (or artifact owner's, when caller has share privileges) Living Report schedule
     * configured via `ActionScheduledJobDriver` + `__RefreshAndSnapshotArtifact`.
     */
    @Query(() => LivingReportScheduleResult)
    async GetArtifactLivingReportSchedule(
        @Arg('artifactId', () => String) artifactId: string,
        @Ctx() context?: AppContext,
    ): Promise<LivingReportScheduleResult> {
        const auth = await this.authorizeLivingReportArtifact(artifactId, 'read', context);
        if (auth.ErrorMessage || !auth.User || !auth.Provider || !auth.Perms) {
            return { Success: false, ErrorMessage: auth.ErrorMessage || 'Authorization failed.' };
        }
        const systemActor = UserCache.Instance.GetSystemUser();
        if (!systemActor) {
            return { Success: false, ErrorMessage: 'System user is unavailable to inspect schedules.' };
        }
        const actionCtx = await this.resolveLivingReportActionContext(systemActor);
        const matches = await this.findLivingReportJobsForArtifact(
            auth.Provider,
            systemActor,
            auth.ArtifactID,
            actionCtx,
        );
        const ownMatch = matches.find((m) => m.OwnerUserID && UUIDsEqual(m.OwnerUserID, auth.User.ID));
        const isArtifactOwner = auth.Perms.Source === 'Owner';
        const visibleMatch = ownMatch ?? (isArtifactOwner ? matches[0] : undefined);
        const isCallerScheduleOwner = Boolean(
            visibleMatch?.OwnerUserID && UUIDsEqual(visibleMatch.OwnerUserID, auth.User.ID),
        );
        return {
            Success: true,
            Schedule: visibleMatch
                ? this.formatLivingReportScheduleItem({
                      ...visibleMatch,
                      IsCallerScheduleOwner: isCallerScheduleOwner,
                      CanDelete: isCallerScheduleOwner || isArtifactOwner,
                  })
                : undefined,
        };
    }

    /**
     * Creates or updates a user-owned `MJ: Scheduled Jobs` Living Report schedule for an editable artifact,
     * forcing `ValueType: 'Static'`, `FreezeRefreshedBlocks: 'false'`, and >= 5-minute cron cadence.
     */
    @Mutation(() => LivingReportScheduleResult)
    async UpsertArtifactLivingReportSchedule(
        @Arg('artifactId', () => String) artifactId: string,
        @Arg('cronExpression', () => String) cronExpression: string,
        @Arg('timezone', () => String, { nullable: true }) timezone?: string,
        @Arg('name', () => String, { nullable: true }) name?: string,
        @Arg('enabled', () => Boolean, { nullable: true }) enabled?: boolean,
        @Arg('forceSaveIfUnchanged', () => Boolean, { nullable: true }) forceSaveIfUnchanged?: boolean,
        @Arg('scheduleId', () => String, { nullable: true }) scheduleId?: string,
        @Ctx() context?: AppContext,
    ): Promise<LivingReportScheduleResult> {
        const auth = await this.authorizeLivingReportArtifact(artifactId, 'edit', context);
        if (auth.ErrorMessage || !auth.User || !auth.Provider || !auth.Perms) {
            return { Success: false, ErrorMessage: auth.ErrorMessage || 'Authorization failed.' };
        }

        const validation = ValidateLivingReportScheduleInput(cronExpression ?? '', timezone ?? 'UTC');
        if (!validation.Valid) {
            return { Success: false, ErrorMessage: validation.ErrorMessage || 'Invalid schedule configuration.' };
        }

        const systemActor = UserCache.Instance.GetSystemUser();
        if (!systemActor) {
            return { Success: false, ErrorMessage: 'System user is unavailable to persist schedules.' };
        }

        const trimmedScheduleId = (scheduleId ?? '').trim();
        if (trimmedScheduleId && !IsValidUUID(trimmedScheduleId)) {
            return { Success: false, ErrorMessage: 'scheduleId must be a valid UUID.' };
        }

        const actionCtx = await this.resolveLivingReportActionContext(systemActor);
        const existingMatches = await this.findLivingReportJobsForArtifact(
            auth.Provider,
            systemActor,
            auth.ArtifactID,
            actionCtx,
        );

        let targetMatch = trimmedScheduleId
            ? existingMatches.find((m) => UUIDsEqual(m.ID, trimmedScheduleId))
            : existingMatches.find((m) => m.OwnerUserID && UUIDsEqual(m.OwnerUserID, auth.User.ID));

        if (trimmedScheduleId && !targetMatch) {
            return {
                Success: false,
                ErrorMessage: 'Target Living Report schedule was not found for this artifact.',
            };
        }
        if (targetMatch && (!targetMatch.OwnerUserID || !UUIDsEqual(targetMatch.OwnerUserID, auth.User.ID))) {
            return {
                Success: false,
                ErrorMessage: 'Permission denied: only the schedule owner may modify this Living Report schedule.',
            };
        }

        const job = await auth.Provider.GetEntityObject<MJScheduledJobEntity>('MJ: Scheduled Jobs', systemActor);
        if (targetMatch) {
            const loaded = await job.Load(targetMatch.ID);
            if (!loaded) {
                return { Success: false, ErrorMessage: 'Failed to load Living Report schedule.' };
            }
        } else {
            job.NewRecord();
            job.OwnerUserID = auth.User.ID;
            job.JobTypeID = actionCtx.JobTypeID;
        }

        const rawName = (name ?? '').trim();
        const fallbackName = `Living Report: ${auth.ArtifactID.slice(0, 8)}`;
        job.Name = (rawName || targetMatch?.Name || fallbackName).slice(0, MAX_LIVING_REPORT_NAME_LENGTH);
        job.Description = 'Automated Living Report refresh via Refresh and Snapshot Artifact action.';
        job.CronExpression = validation.NormalizedCron;
        job.Timezone = validation.NormalizedTimezone;
        const isEnabled = enabled ?? true;
        job.Status = isEnabled ? 'Active' : 'Disabled';
        job.NextRunAt = isEnabled ? validation.NextRunAt ?? null : null;
        job.Configuration = BuildLivingReportJobConfiguration({
            actionId: actionCtx.ActionID,
            artifactId: auth.ArtifactID,
            paramIds: actionCtx.ParamIDs,
            forceSaveIfUnchanged: Boolean(forceSaveIfUnchanged),
        });

        const saved = await job.Save();
        if (!saved) {
            return {
                Success: false,
                ErrorMessage: job.LatestResult?.CompleteMessage || 'Failed to save Living Report schedule.',
            };
        }

        return {
            Success: true,
            Schedule: this.formatLivingReportScheduleItem({
                ID: job.ID,
                Name: job.Name,
                CronExpression: job.CronExpression,
                Timezone: job.Timezone,
                Status: job.Status,
                ForceSaveIfUnchanged: Boolean(forceSaveIfUnchanged),
                LastRunAt: job.LastRunAt ?? null,
                NextRunAt: job.NextRunAt ?? null,
                RunCount: Number(job.RunCount ?? 0),
                SuccessCount: Number(job.SuccessCount ?? 0),
                FailureCount: Number(job.FailureCount ?? 0),
                IsCallerScheduleOwner: true,
                CanDelete: true,
            }),
        };
    }

    /**
     * Deletes a Living Report schedule bound to `artifactId` when requested by the schedule owner or artifact owner.
     */
    @Mutation(() => DeleteLivingReportScheduleResult)
    async DeleteArtifactLivingReportSchedule(
        @Arg('artifactId', () => String) artifactId: string,
        @Arg('scheduleId', () => String) scheduleId: string,
        @Ctx() context?: AppContext,
    ): Promise<DeleteLivingReportScheduleResult> {
        const auth = await this.authorizeLivingReportArtifact(artifactId, 'edit', context);
        if (auth.ErrorMessage || !auth.User || !auth.Provider || !auth.Perms) {
            return { Success: false, Deleted: false, ErrorMessage: auth.ErrorMessage || 'Authorization failed.' };
        }
        const trimmedScheduleId = (scheduleId ?? '').trim();
        if (!trimmedScheduleId || !IsValidUUID(trimmedScheduleId)) {
            return { Success: false, Deleted: false, ErrorMessage: 'A valid scheduleId UUID is required.' };
        }
        const systemActor = UserCache.Instance.GetSystemUser();
        if (!systemActor) {
            return { Success: false, Deleted: false, ErrorMessage: 'System user is unavailable to delete schedules.' };
        }

        const actionCtx = await this.resolveLivingReportActionContext(systemActor);
        const matches = await this.findLivingReportJobsForArtifact(
            auth.Provider,
            systemActor,
            auth.ArtifactID,
            actionCtx,
        );
        const match = matches.find((m) => UUIDsEqual(m.ID, trimmedScheduleId));
        if (!match) {
            return {
                Success: false,
                Deleted: false,
                ErrorMessage: 'Living Report schedule not found for this artifact.',
            };
        }
        const isScheduleOwner = Boolean(match.OwnerUserID && UUIDsEqual(match.OwnerUserID, auth.User.ID));
        const isArtifactOwner = auth.Perms.Source === 'Owner';
        if (!isScheduleOwner && !isArtifactOwner) {
            return {
                Success: false,
                Deleted: false,
                ErrorMessage: 'Permission denied: only the schedule owner or artifact owner may delete this schedule.',
            };
        }

        const job = await auth.Provider.GetEntityObject<MJScheduledJobEntity>('MJ: Scheduled Jobs', systemActor);
        const loaded = await job.Load(match.ID);
        if (!loaded) {
            return { Success: false, Deleted: false, ErrorMessage: 'Failed to load schedule record.' };
        }
        const deleted = await job.Delete();
        if (!deleted) {
            return {
                Success: false,
                Deleted: false,
                ErrorMessage: job.LatestResult?.CompleteMessage || 'Failed to delete schedule.',
            };
        }
        return { Success: true, Deleted: true };
    }
}

@ObjectType()
export class RefreshLivingArtifactOutput {
    @Field(() => Boolean)
    public Success!: boolean;

    @Field(() => Boolean)
    public Changed!: boolean;

    @Field(() => Boolean)
    public SavedNewVersion!: boolean;

    @Field(() => String, { nullable: true })
    public ArtifactVersionID?: string;

    @Field(() => Int, { nullable: true })
    public VersionNumber?: number;

    @Field(() => String, { nullable: true })
    public DiffSummary?: string;

    @Field(() => [String], { nullable: true })
    public HighlightLines?: string[];

    @Field(() => String, { nullable: true })
    public ErrorMessage?: string;
}

@ObjectType()
export class LivingReportScheduleItem {
    @Field(() => String)
    public ScheduleID!: string;

    @Field(() => String)
    public Name!: string;

    @Field(() => String)
    public CronExpression!: string;

    @Field(() => String)
    public Timezone!: string;

    @Field(() => String)
    public Status!: string;

    @Field(() => Boolean)
    public Enabled!: boolean;

    @Field(() => Boolean)
    public ForceSaveIfUnchanged!: boolean;

    @Field(() => String, { nullable: true })
    public LastRunAt?: string;

    @Field(() => String, { nullable: true })
    public NextRunAt?: string;

    @Field(() => Int)
    public RunCount!: number;

    @Field(() => Int)
    public SuccessCount!: number;

    @Field(() => Int)
    public FailureCount!: number;

    @Field(() => Boolean)
    public IsCallerScheduleOwner!: boolean;

    @Field(() => Boolean)
    public CanDelete!: boolean;
}

@ObjectType()
export class LivingReportScheduleResult {
    @Field(() => Boolean)
    public Success!: boolean;

    @Field(() => LivingReportScheduleItem, { nullable: true })
    public Schedule?: LivingReportScheduleItem;

    @Field(() => String, { nullable: true })
    public ErrorMessage?: string;
}

@ObjectType()
export class DeleteLivingReportScheduleResult {
    @Field(() => Boolean)
    public Success!: boolean;

    @Field(() => Boolean)
    public Deleted!: boolean;

    @Field(() => String, { nullable: true })
    public ErrorMessage?: string;
}

@ObjectType()
export class RestoreArtifactVersionResultOutput {
    @Field(() => Boolean)
    public Success!: boolean;

    @Field(() => String, { nullable: true })
    public ErrorMessage?: string;

    @Field(() => String, { nullable: true })
    public VersionID?: string;

    @Field(() => Int, { nullable: true })
    public VersionNumber?: number;
}

@ObjectType()
export class ExecuteAnchoredCommentAgentMentionPayload {
    @Field(() => Boolean)
    public Success!: boolean;

    @Field(() => String)
    public AgentHandle!: string;

    @Field(() => String)
    public AgentMode!: string;

    @Field(() => String, { nullable: true })
    public ReplyBody?: string;

    @Field(() => String, { nullable: true })
    public UpdatedContent?: string;

    @Field(() => String, { nullable: true })
    public VersionID?: string;

    @Field(() => Int, { nullable: true })
    public VersionNumber?: number;

    @Field(() => Boolean, { nullable: true })
    public SuggestionSaved?: boolean;

    @Field(() => String, { nullable: true })
    public SuggestionError?: string;

    @Field(() => String, { nullable: true })
    public ErrorMessage?: string;
}
