/**
 * @fileoverview Narrowly scoped server-side attachment upload resolver for end users.
 *
 * Allows authenticated users (including `UI`-role users who lack direct `CanCreate` on
 * `MJ: Files` and `MJ: File Entity Record Links`) to upload non-inline attachments ONLY to:
 *   1. A `MJ: Conversation Details` message they own (or in a conversation they own when
 *      the detail row has no `UserID`), OR
 *   2. A target entity record they have both `CanRead` and `CanUpdate` permission on
 *      (including Update RLS filters).
 *
 * Security invariants:
 *   - Never grants `CanCreate` on `MJ: Files` or `MJ: File Entity Record Links` to `UI`.
 *   - Target authorization runs at BOTH token-mint and finalize.
 *   - MIME allowlist and max byte size are enforced server-side on both declared metadata
 *     and actual staged buffer bytes.
 *   - Storage account selection is strictly server-side (never client-supplied) and gated
 *     through `StorageAccessEvaluator`.
 *   - Creates the `MJ: Files` row and attachment/link row via the MJ system user strictly
 *     after caller authorization succeeds (fails closed if no system user is configured).
 *   - Refuses scope-limited principals via `@RefuseScopeLimitedPrincipals()`.
 */

import { Arg, Ctx, Field, InputType, Int, Mutation, ObjectType, Resolver } from 'type-graphql';
import { ConversationUtility } from '@memberjunction/ai-core-plus';
import {
    CompositeKey,
    EntityInfo,
    EntityPermissionType,
    IMetadataProvider,
    LogError,
    RunView,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import type {
    MJConversationDetailAttachmentEntity,
    MJConversationDetailEntity,
    MJConversationEntity,
    MJFileEntityRecordLinkEntity,
} from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { FileStorageEngine, StorageAccessEvaluator } from '@memberjunction/storage';
import { ApiRoute } from '../apiRoot.js';
import { RefuseScopeLimitedPrincipals } from '../auth/scopeLimitedAccess.js';
import { MediaAccessKeyManager } from '../rest/MediaAccessKeys.js';
import { UploadTokenManager } from '../rest/UploadTokenManager.js';
import type { AppContext } from '../types.js';
import { GetReadWriteProvider } from '../util.js';

/** Default server-side maximum attachment size (25 MB). */
export const DEFAULT_MAX_SCOPED_ATTACHMENT_BYTES = 25 * 1024 * 1024; // matches MobileApp default ceiling

/** Maximum permitted attachment filename length after sanitization. */
const MAX_ATTACHMENT_FILENAME_LENGTH = 255;

/** Entities disallowed as arbitrary record-link upload targets. */
const BLOCKED_RECORD_LINK_ENTITIES = new Set<string>([
    'mj: files',
    'mj: file entity record links',
]);

/** Server-side MIME allowlist for scoped chat and record attachment uploads. */
export const DEFAULT_ALLOWED_ATTACHMENT_MIME_TYPES: readonly string[] = [
    'image/jpeg',
    'image/png',
    'image/gif',
    'image/webp',
    'image/heic',
    'image/heif',
    'audio/mpeg',
    'audio/mp4',
    'audio/aac',
    'audio/wav',
    'audio/ogg',
    'audio/webm',
    'video/mp4',
    'video/quicktime',
    'video/webm',
    'application/pdf',
    'text/plain',
    'text/csv',
    'text/markdown',
    'application/json',
    'application/msword',
    'application/vnd.ms-excel',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/rtf',
    'text/rtf',
    'application/zip',
];

const ALLOWED_MIME_SET = new Set<string>(DEFAULT_ALLOWED_ATTACHMENT_MIME_TYPES);

/** Input for minting a scoped attachment upload stage token. */
@InputType()
export class ScopedAttachmentUploadTokenInput {
    @Field(() => String)
    FileName: string;

    @Field(() => String)
    MimeType: string;

    @Field(() => Int)
    SizeBytes: number;

    @Field(() => String, { nullable: true })
    ConversationDetailID?: string;

    @Field(() => String, { nullable: true })
    EntityName?: string;

    @Field(() => String, { nullable: true })
    RecordID?: string;
}

/** Response payload for {@link AttachmentUploadResolver.CreateScopedAttachmentUploadToken}. */
@ObjectType()
export class ScopedAttachmentUploadTokenPayload {
    @Field(() => Boolean)
    Success: boolean;

    @Field(() => String, { nullable: true })
    Token?: string;

    @Field(() => String, { nullable: true })
    Url?: string;

    @Field(() => String, { nullable: true })
    ErrorMessage?: string;
}

/** Input for finalizing a staged scoped attachment upload. */
@InputType()
export class FinalizeScopedAttachmentUploadInput {
    @Field(() => String)
    UploadToken: string;

    @Field(() => String)
    FileName: string;

    @Field(() => String)
    MimeType: string;

    @Field(() => String, { nullable: true })
    ConversationDetailID?: string;

    @Field(() => String, { nullable: true })
    EntityName?: string;

    @Field(() => String, { nullable: true })
    RecordID?: string;

    @Field(() => Int, { nullable: true })
    DisplayOrder?: number;
}

/** Response payload for {@link AttachmentUploadResolver.FinalizeScopedAttachmentUpload}. */
@ObjectType()
export class FinalizeScopedAttachmentUploadPayload {
    @Field(() => Boolean)
    Success: boolean;

    @Field(() => String, { nullable: true })
    FileID?: string;

    @Field(() => String, { nullable: true })
    AttachmentID?: string;

    @Field(() => String, { nullable: true })
    LinkID?: string;

    @Field(() => String, { nullable: true })
    MimeType?: string;

    @Field(() => Int, { nullable: true })
    SizeBytes?: number;

    @Field(() => String, { nullable: true })
    ErrorMessage?: string;
}

/** Resolved and authorized attachment target. */
type AuthorizedTarget =
    | {
          readonly Kind: 'conversation-detail';
          readonly ConversationDetailID: string;
      }
    | {
          readonly Kind: 'entity-record';
          readonly EntityInfo: EntityInfo;
          readonly RecordKey: CompositeKey;
      };

type AuthorizationOutcome =
    | { readonly Ok: true; readonly Target: AuthorizedTarget; readonly ErrorMessage?: never }
    | { readonly Ok: false; readonly ErrorMessage: string; readonly Target?: never };

/** Normalizes a MIME type by lowercasing and stripping parameters (`; charset=utf-8`). */
export function NormalizeAttachmentMimeType(raw: string | undefined | null): string {
    if (typeof raw !== 'string') {
        return '';
    }
    return raw.split(';')[0].trim().toLowerCase();
}

/** Sanitizes a client-provided filename against traversal, control chars, and extreme lengths. */
export function SanitizeAttachmentFileName(raw: string | undefined | null): string {
    if (typeof raw !== 'string') {
        return '';
    }
    const cleaned = raw
        .replace(/[/\\]+/g, '_')
        .replace(/^\.+/, '')
        .replace(/[\x00-\x1f\x7f]/g, '')
        .trim();
    if (!cleaned) {
        return '';
    }
    return cleaned.slice(0, MAX_ATTACHMENT_FILENAME_LENGTH);
}

/** Resolves the configured max attachment size (bytes), clamped to the upload stage ceiling. */
export function ResolveMaxScopedAttachmentBytes(): number {
    const raw = process.env.MJ_ATTACHMENT_MAX_BYTES?.trim();
    const ceiling = UploadTokenManager.Instance.MaxFileSizeBytes;
    if (raw) {
        const parsed = Number.parseInt(raw, 10);
        if (Number.isFinite(parsed) && parsed > 0) {
            return Math.min(parsed, ceiling);
        }
    }
    return Math.min(DEFAULT_MAX_SCOPED_ATTACHMENT_BYTES, ceiling);
}

/** Validates MIME allowlist and byte size limits server-side. */
export function ValidateScopedAttachmentMetadata(
    fileName: string,
    mimeType: string,
    sizeBytes: number,
    maxBytes: number = ResolveMaxScopedAttachmentBytes(),
):
    | { readonly Valid: true; readonly FileName: string; readonly MimeType: string; readonly ErrorMessage?: never }
    | { readonly Valid: false; readonly ErrorMessage: string; readonly FileName?: never; readonly MimeType?: never } {
    const cleanName = SanitizeAttachmentFileName(fileName);
    if (!cleanName) {
        return { Valid: false, ErrorMessage: 'A valid attachment file name is required.' };
    }
    const normalizedMime = NormalizeAttachmentMimeType(mimeType);
    if (!normalizedMime || !ALLOWED_MIME_SET.has(normalizedMime)) {
        return {
            Valid: false,
            ErrorMessage: normalizedMime
                ? `File type '${normalizedMime}' is not allowed for attachment uploads.`
                : 'A valid attachment MIME type is required.',
        };
    }
    if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
        return { Valid: false, ErrorMessage: 'Attachment size must be a positive number of bytes.' };
    }
    if (sizeBytes > maxBytes) {
        const maxMb = (maxBytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, '');
        return {
            Valid: false,
            ErrorMessage: `Attachment exceeds the maximum allowed size of ${maxMb} MB.`,
        };
    }
    return { Valid: true, FileName: cleanName, MimeType: normalizedMime };
}

/** Maps an MJ attachment type onto the `MJ: AI Modalities` row name. */
function modalityNameForMime(mimeType: string): 'Image' | 'Audio' | 'Video' | 'File' {
    const attachmentType = ConversationUtility.GetAttachmentTypeFromMime(mimeType);
    switch (attachmentType) {
        case 'Image':
            return 'Image';
        case 'Audio':
            return 'Audio';
        case 'Video':
            return 'Video';
        default:
            return 'File';
    }
}

/**
 * Validates that a parsed {@link CompositeKey} specifies every primary key column of `entityInfo`
 * exactly once (case-insensitive, no non-PK columns, no duplicates, no empty values), and returns
 * a canonicalized key ordered to match `entityInfo.PrimaryKeys`.
 */
function validateAndCanonicalizePrimaryKey(entityInfo: EntityInfo, candidate: CompositeKey): CompositeKey | null {
    const primaryKeys = entityInfo.PrimaryKeys;
    if (!primaryKeys || primaryKeys.length === 0) {
        return null;
    }
    if (candidate.KeyValuePairs.length !== primaryKeys.length) {
        return null;
    }
    const pkByLowerName = new Map<string, string>();
    for (const pk of primaryKeys) {
        pkByLowerName.set(pk.Name.toLowerCase(), pk.Name);
    }

    const valueByCanonicalName = new Map<string, string | number | boolean>();
    for (const pair of candidate.KeyValuePairs) {
        const canonicalName = pkByLowerName.get(pair.FieldName.toLowerCase());
        if (!canonicalName || valueByCanonicalName.has(canonicalName)) {
            return null;
        }
        if (pair.Value === null || pair.Value === undefined) {
            return null;
        }
        const trimmed = String(pair.Value).trim();
        if (trimmed.length === 0) {
            return null;
        }
        valueByCanonicalName.set(canonicalName, pair.Value as string | number | boolean);
    }

    if (valueByCanonicalName.size !== primaryKeys.length) {
        return null;
    }

    return CompositeKey.FromKeyValuePairs(
        primaryKeys.map((pk) => ({
            FieldName: pk.Name,
            Value: valueByCanonicalName.get(pk.Name)!,
        })),
    );
}

/**
 * Verifies the caller owns the target conversation detail OR has Read+Update permission
 * (including effective Update row filters) on the target entity record.
 */
async function authorizeAttachmentTarget(
    params: {
        ConversationDetailID?: string;
        EntityName?: string;
        RecordID?: string;
    },
    user: UserInfo,
    provider: IMetadataProvider,
): Promise<AuthorizationOutcome> {
    const detailId = params.ConversationDetailID?.trim() ?? '';
    const entityName = params.EntityName?.trim() ?? '';
    const recordId = params.RecordID?.trim() ?? '';

    const hasConversationTarget = detailId.length > 0;
    const hasRecordTarget = entityName.length > 0 || recordId.length > 0;

    if (hasConversationTarget === hasRecordTarget) {
        return {
            Ok: false,
            ErrorMessage: 'Provide either ConversationDetailID or both EntityName and RecordID.',
        };
    }

    if (hasConversationTarget) {
        const attachmentEntityInfo = provider.EntityByName('MJ: Conversation Detail Attachments');
        const attachmentPerms = attachmentEntityInfo?.GetUserPermisions(user);
        if (!attachmentPerms?.CanCreate) {
            return {
                Ok: false,
                ErrorMessage: 'You do not have permission to create conversation attachments.',
            };
        }

        const detail = await provider.GetEntityObject<MJConversationDetailEntity>('MJ: Conversation Details', user);
        const detailLoaded = await detail.Load(detailId);
        if (!detailLoaded) {
            return {
                Ok: false,
                ErrorMessage: 'Conversation message not found or access denied.',
            };
        }

        if (detail.UserID) {
            if (!UUIDsEqual(detail.UserID, user.ID)) {
                return {
                    Ok: false,
                    ErrorMessage: 'You may only attach files to your own conversation messages.',
                };
            }
        } else {
            const conversation = await provider.GetEntityObject<MJConversationEntity>('MJ: Conversations', user);
            const convLoaded = detail.ConversationID ? await conversation.Load(detail.ConversationID) : false;
            if (!convLoaded || !conversation.UserID || !UUIDsEqual(conversation.UserID, user.ID)) {
                return {
                    Ok: false,
                    ErrorMessage: 'You may only attach files to conversations you own.',
                };
            }
        }

        return {
            Ok: true,
            Target: {
                Kind: 'conversation-detail',
                ConversationDetailID: detail.ID,
            },
        };
    }

    if (!entityName || !recordId) {
        return {
            Ok: false,
            ErrorMessage: 'Both EntityName and RecordID are required for record attachments.',
        };
    }

    if (BLOCKED_RECORD_LINK_ENTITIES.has(entityName.toLowerCase())) {
        return {
            Ok: false,
            ErrorMessage: `Attachments cannot target '${entityName}' directly.`,
        };
    }

    const entityInfo = provider.EntityByName(entityName);
    if (!entityInfo) {
        return {
            Ok: false,
            ErrorMessage: `Entity '${entityName}' was not found.`,
        };
    }

    const perms = entityInfo.GetUserPermisions(user);
    if (!perms.CanRead || !perms.CanUpdate) {
        return {
            Ok: false,
            ErrorMessage: `You do not have permission to edit '${entityInfo.Name}' records.`,
        };
    }

    const primaryKeys = entityInfo.PrimaryKeys;
    if (!primaryKeys || primaryKeys.length === 0) {
        return {
            Ok: false,
            ErrorMessage: `Entity '${entityInfo.Name}' does not define primary key columns.`,
        };
    }

    const parsedKey = CompositeKey.FromURLSegment(entityInfo, recordId);
    const canonicalKey = validateAndCanonicalizePrimaryKey(entityInfo, parsedKey);
    if (!canonicalKey) {
        return {
            Ok: false,
            ErrorMessage: `Invalid primary key for entity '${entityInfo.Name}'.`,
        };
    }

    const updateRowFilter = entityInfo.GetEffectiveRowFilterWhereClause(user, EntityPermissionType.Update, '').trim();
    const pkWhereClause = canonicalKey.ToWhereClause();
    const extraFilter = updateRowFilter ? `(${pkWhereClause}) AND (${updateRowFilter})` : pkWhereClause;

    const pkFieldNames = primaryKeys.map((pk) => pk.Name);
    const rv = RunView.FromMetadataProvider(provider);
    const recordRes = await rv.RunView<Record<string, unknown>>(
        {
            EntityName: entityInfo.Name,
            Fields: pkFieldNames,
            ExtraFilter: extraFilter,
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'simple',
        },
        user,
    );
    if (!recordRes.Success || !recordRes.Results || recordRes.Results.length === 0) {
        return {
            Ok: false,
            ErrorMessage: `Target record not found or you do not have permission to edit it.`,
        };
    }

    const authorizedRecordKey = CompositeKey.FromEntityRecord(entityInfo, recordRes.Results[0]);
    const verifiedAuthorizedKey = validateAndCanonicalizePrimaryKey(entityInfo, authorizedRecordKey);
    if (!verifiedAuthorizedKey) {
        return {
            Ok: false,
            ErrorMessage: `Target record primary key could not be verified.`,
        };
    }

    return {
        Ok: true,
        Target: {
            Kind: 'entity-record',
            EntityInfo: entityInfo,
            RecordKey: verifiedAuthorizedKey,
        },
    };
}

/** Resolves the `MJ: AI Modalities` row ID matching the attachment MIME type. */
async function resolveModalityId(
    mimeType: string,
    provider: IMetadataProvider,
    systemUser: UserInfo,
): Promise<string | null> {
    const targetName = modalityNameForMime(mimeType).toLowerCase();
    const rv = RunView.FromMetadataProvider(provider);
    const result = await rv.RunView<{ ID: string; Name: string }>(
        {
            EntityName: 'MJ: AI Modalities',
            Fields: ['ID', 'Name'],
            ResultType: 'simple',
        },
        systemUser,
    );
    if (!result.Success || !result.Results) {
        return null;
    }
    const matched = result.Results.find((row) => row.Name.toLowerCase() === targetName);
    return matched?.ID ?? null;
}

/** Resolves the server's default storage account and ensures the caller has Write access to it. */
async function resolveAuthorizedDefaultStorageAccountId(
    user: UserInfo,
    systemUser: UserInfo,
    provider: IMetadataProvider,
): Promise<
    | { readonly Ok: true; readonly AccountID: string; readonly ErrorMessage?: never }
    | { readonly Ok: false; readonly ErrorMessage: string; readonly AccountID?: never }
> {
    await FileStorageEngine.Instance.Config(false, systemUser, provider);
    const resolved = FileStorageEngine.Instance.ResolveStorageAccount();
    if (!resolved) {
        return {
            Ok: false,
            ErrorMessage: 'No file storage account is configured on this server.',
        };
    }
    const canWrite = await StorageAccessEvaluator.Instance.UserCanAccessAccount(
        resolved.account.ID,
        user,
        'Write',
        provider,
    );
    if (!canWrite) {
        return {
            Ok: false,
            ErrorMessage: 'You do not have write access to the configured attachment storage account.',
        };
    }
    return { Ok: true, AccountID: resolved.account.ID };
}

/**
 * GraphQL resolver providing a narrowly scoped server-side upload path for chat and
 * editable-record attachments without granting `UI`-role users `CanCreate` on `MJ: Files`
 * or `MJ: File Entity Record Links`.
 */
@RefuseScopeLimitedPrincipals()
@Resolver()
export class AttachmentUploadResolver {
    @Mutation(() => ScopedAttachmentUploadTokenPayload)
    async CreateScopedAttachmentUploadToken(
        @Arg('input', () => ScopedAttachmentUploadTokenInput) input: ScopedAttachmentUploadTokenInput,
        @Ctx() context: AppContext,
    ): Promise<ScopedAttachmentUploadTokenPayload> {
        const user = context.userPayload?.userRecord;
        if (!user?.ID) {
            return { Success: false, ErrorMessage: 'Authentication required to upload attachments.' };
        }

        const validation = ValidateScopedAttachmentMetadata(input.FileName, input.MimeType, input.SizeBytes);
        if (!validation.Valid) {
            return { Success: false, ErrorMessage: validation.ErrorMessage };
        }

        try {
            const provider = GetReadWriteProvider(context.providers);
            const auth = await authorizeAttachmentTarget(
                {
                    ConversationDetailID: input.ConversationDetailID,
                    EntityName: input.EntityName,
                    RecordID: input.RecordID,
                },
                user,
                provider,
            );
            if (!auth.Ok) {
                return { Success: false, ErrorMessage: auth.ErrorMessage };
            }

            const systemUser = await WellKnownUserSource.Instance.GetSystemUser(provider);
            if (!systemUser) {
                return {
                    Success: false,
                    ErrorMessage: 'Server attachment upload is unavailable: system user is not configured.',
                };
            }

            const account = await resolveAuthorizedDefaultStorageAccountId(user, systemUser, provider);
            if (!account.Ok) {
                return { Success: false, ErrorMessage: account.ErrorMessage };
            }

            const boundMaxBytes = Math.min(Math.floor(input.SizeBytes), ResolveMaxScopedAttachmentBytes());
            const mint = MediaAccessKeyManager.Instance.SignUpload(user.ID, undefined, boundMaxBytes);
            return {
                Success: true,
                Token: mint.Token,
                Url: ApiRoute('/media/upload-stage'),
            };
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            LogError(`AttachmentUploadResolver.CreateScopedAttachmentUploadToken failed: ${message}`);
            return { Success: false, ErrorMessage: 'Failed to prepare attachment upload.' };
        }
    }

    @Mutation(() => FinalizeScopedAttachmentUploadPayload)
    async FinalizeScopedAttachmentUpload(
        @Arg('input', () => FinalizeScopedAttachmentUploadInput) input: FinalizeScopedAttachmentUploadInput,
        @Ctx() context: AppContext,
    ): Promise<FinalizeScopedAttachmentUploadPayload> {
        const user = context.userPayload?.userRecord;
        if (!user?.ID) {
            return { Success: false, ErrorMessage: 'Authentication required to finalize attachment upload.' };
        }

        if (!input.UploadToken?.trim()) {
            return { Success: false, ErrorMessage: 'A valid UploadToken is required.' };
        }

        try {
            const provider = GetReadWriteProvider(context.providers);

            // Re-verify caller authorization on the target BEFORE consuming the staged upload or writing anything.
            const auth = await authorizeAttachmentTarget(
                {
                    ConversationDetailID: input.ConversationDetailID,
                    EntityName: input.EntityName,
                    RecordID: input.RecordID,
                },
                user,
                provider,
            );
            if (!auth.Ok) {
                return { Success: false, ErrorMessage: auth.ErrorMessage };
            }

            const systemUser = await WellKnownUserSource.Instance.GetSystemUser(provider);
            if (!systemUser) {
                return {
                    Success: false,
                    ErrorMessage: 'Server attachment upload is unavailable: system user is not configured.',
                };
            }

            const staged = UploadTokenManager.Instance.Consume(input.UploadToken, user.ID);
            if (!staged) {
                return {
                    Success: false,
                    ErrorMessage: 'Upload token is invalid, expired, or has already been used.',
                };
            }

            // Re-validate MIME and size strictly against the actual staged buffer bytes.
            const validation = ValidateScopedAttachmentMetadata(
                input.FileName || staged.fileName,
                input.MimeType || staged.mimeType,
                staged.buffer.length,
            );
            if (!validation.Valid) {
                return { Success: false, ErrorMessage: validation.ErrorMessage };
            }

            const account = await resolveAuthorizedDefaultStorageAccountId(user, systemUser, provider);
            if (!account.Ok) {
                return { Success: false, ErrorMessage: account.ErrorMessage };
            }

            const uploadResult = await FileStorageEngine.Instance.UploadFile({
                content: staged.buffer,
                fileName: validation.FileName,
                mimeType: validation.MimeType,
                contextUser: systemUser,
                storageAccountId: account.AccountID,
                provider,
            });

            if (auth.Target.Kind === 'conversation-detail') {
                const modalityId = await resolveModalityId(validation.MimeType, provider, systemUser);
                if (!modalityId) {
                    LogError(
                        `AttachmentUploadResolver: File ${uploadResult.FileID} uploaded, but no matching AI Modality was found for '${validation.MimeType}'.`,
                    );
                    return {
                        Success: false,
                        ErrorMessage: 'This deployment has no matching modality configured for the attachment.',
                    };
                }

                const attachmentRow = await provider.GetEntityObject<MJConversationDetailAttachmentEntity>(
                    'MJ: Conversation Detail Attachments',
                    systemUser,
                );
                attachmentRow.NewRecord();
                attachmentRow.ConversationDetailID = auth.Target.ConversationDetailID;
                attachmentRow.ModalityID = modalityId;
                attachmentRow.MimeType = validation.MimeType;
                attachmentRow.FileName = validation.FileName;
                attachmentRow.FileSizeBytes = staged.buffer.length;
                attachmentRow.DisplayOrder = input.DisplayOrder ?? 0;
                attachmentRow.FileID = uploadResult.FileID;
                attachmentRow.InlineData = null;

                const saved = await attachmentRow.Save();
                if (!saved) {
                    const detailMsg = attachmentRow.LatestResult?.CompleteMessage ?? 'Failed to link attachment to message.';
                    LogError(
                        `AttachmentUploadResolver: File ${uploadResult.FileID} uploaded, but saving Conversation Detail Attachment failed: ${detailMsg}`,
                    );
                    return { Success: false, ErrorMessage: detailMsg };
                }

                return {
                    Success: true,
                    FileID: uploadResult.FileID,
                    AttachmentID: attachmentRow.ID,
                    MimeType: validation.MimeType,
                    SizeBytes: staged.buffer.length,
                };
            }

            const linkRow = await provider.GetEntityObject<MJFileEntityRecordLinkEntity>(
                'MJ: File Entity Record Links',
                systemUser,
            );
            linkRow.NewRecord();
            linkRow.FileID = uploadResult.FileID;
            linkRow.EntityID = auth.Target.EntityInfo.ID;
            linkRow.RecordID = auth.Target.RecordKey.ToCompactURLSegment();

            const linkSaved = await linkRow.Save();
            if (!linkSaved) {
                const detailMsg = linkRow.LatestResult?.CompleteMessage ?? 'Failed to link file to record.';
                LogError(
                    `AttachmentUploadResolver: File ${uploadResult.FileID} uploaded, but saving File Entity Record Link failed: ${detailMsg}`,
                );
                return { Success: false, ErrorMessage: detailMsg };
            }

            return {
                Success: true,
                FileID: uploadResult.FileID,
                LinkID: linkRow.ID,
                MimeType: validation.MimeType,
                SizeBytes: staged.buffer.length,
            };
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            LogError(`AttachmentUploadResolver.FinalizeScopedAttachmentUpload failed: ${message}`);
            return { Success: false, ErrorMessage: 'Failed to finalize attachment upload.' };
        }
    }
}
