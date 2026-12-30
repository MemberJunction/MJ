import { AssertClientInputWritableForUser, EntityPermissionType, FieldValueCollection, EntitySaveOptions, IMetadataProvider, LogError, UserInfo } from '@memberjunction/core';
import { NormalizeUUID } from '@memberjunction/global';
import { MJFileEntity, MJFileStorageProviderEntity, MJFileStorageAccountEntity } from '@memberjunction/core-entities';
import {
  AppContext,
  Arg,
  Ctx,
  DeleteOptionsInput,
  Field,
  FieldResolver,
  Float,
  InputType,
  Int,
  Mutation,
  ObjectType,
  PubSub,
  PubSubEngine,
  Query,
  Resolver,
  Root,
} from '@memberjunction/server';
import { AssertNotImpersonationSession } from '../auth/impersonationGuard.js';
import { RefuseImpersonationSessions } from '../auth/scopeLimitedAccess.js';
import {
  createDownloadUrl,
  createUploadUrl,
  deleteObject,
  moveObject,
  copyObject,
  listObjects,
  copyObjectBetweenProviders,
  searchAcrossAccounts,
  AccountSearchResult,
  AccountSearchInput,
  FileSearchResult,
  UserContextOptions,
  ExtendedUserContextOptions,
  FileStorageEngine,
  FileStorageBase,
  MultiAccountSearchResult,
  ResolvedFileObject,
  StorageAccessEvaluator,
  StorageAccountAccess,
  StorageAccountAccessDeniedError,
  StorageFileLocation,
  StorageObjectKeyOf,
  StorageObjectMetadata as StoredObjectMetadata,
} from '@memberjunction/storage';
import { CreateMJFileInput, MJFileResolver as FileResolverBase, MJFile_, UpdateMJFileInput } from '../generated/generated.js';
import { FieldMapper } from '@memberjunction/graphql-dataprovider';
import { GetReadOnlyProvider } from '../util.js';
import { ProjectEntityObjectForCaller, ProjectableEntityObject } from '../generic/fieldSecurityTransport.js';
import { ExtractMediaAccessSessionContext, MediaAccessKeyManager } from '../rest/MediaAccessKeys.js';
import { UploadTokenManager } from '../rest/UploadTokenManager.js';
import { DeriveSidecarPath, ParsePeaksSidecar } from './peaksSidecar.js';
import { ApiRoute } from '../apiRoot.js';

@InputType()
export class CreateUploadURLInput {
  @Field(() => String)
  FileID: string;
}

@InputType()
export class UploadStorageFileInput {
  @Field(() => String, { nullable: true })
  FileName?: string;

  @Field(() => String, { nullable: true })
  Base64Data?: string;

  @Field(() => String, { nullable: true })
  UploadToken?: string;

  @Field(() => String, { nullable: true })
  MimeType?: string;

  @Field(() => String, { nullable: true })
  AccountID?: string;

  @Field(() => String, { nullable: true })
  CategoryID?: string;

  @Field(() => String, { nullable: true })
  Description?: string;

  @Field(() => String, { nullable: true })
  PathPrefix?: string;
}

@ObjectType()
export class UploadStorageFilePayload {
  @Field(() => Boolean)
  Success: boolean;

  @Field(() => String, { nullable: true })
  FileID?: string;

  @Field(() => MJFile_, { nullable: true })
  File?: MJFile_;

  @Field(() => String, { nullable: true })
  ErrorMessage?: string;
}

@ObjectType()
export class CreateUploadStageTokenPayload {
  @Field(() => Boolean)
  Success: boolean;

  @Field(() => String, { nullable: true })
  Token?: string;

  @Field(() => String, { nullable: true })
  Url?: string;

  @Field(() => String, { nullable: true })
  ErrorMessage?: string;
}

@ObjectType()
export class CreateFilePayload {
  @Field(() => MJFile_)
  File: MJFile_;
  @Field(() => String)
  UploadUrl: string;
  @Field(() => Boolean)
  NameExists: boolean;
}

@ObjectType()
export class FileExt extends MJFile_ {
  @Field(() => String)
  DownloadUrl: string;
}

@ObjectType()
export class StorageObjectMetadata {
  @Field(() => String)
  name: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => String)
  path: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => String)
  fullPath: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => Int)
  size: number;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => String)
  contentType: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => String)
  lastModified: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => Boolean)
  isDirectory: boolean;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => String, { nullable: true })
  etag?: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => String, { nullable: true })
  cacheControl?: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query
}

@ObjectType()
export class StorageListResult {
  @Field(() => [StorageObjectMetadata])
  objects: StorageObjectMetadata[];  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => [String])
  prefixes: string[];  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query
}

@InputType()
export class ListStorageObjectsInput {
  @Field(() => String)
  AccountID: string;

  @Field(() => String)
  Prefix: string;

  @Field(() => String, { nullable: true })
  Delimiter?: string;
}

@InputType()
export class CreatePreAuthDownloadUrlInput {
  @Field(() => String)
  AccountID: string;

  @Field(() => String)
  ObjectName: string;
}

@InputType()
export class CreatePreAuthUploadUrlInput {
  @Field(() => String)
  AccountID: string;

  @Field(() => String)
  ObjectName: string;

  @Field(() => String, { nullable: true })
  ContentType?: string;
}

@ObjectType()
export class CreatePreAuthUploadUrlPayload {
  @Field(() => String)
  UploadUrl: string;

  @Field(() => String, { nullable: true })
  ProviderKey?: string;
}

@InputType()
export class DeleteStorageObjectInput {
  @Field(() => String)
  AccountID: string;

  @Field(() => String)
  ObjectName: string;
}

@InputType()
export class MoveStorageObjectInput {
  @Field(() => String)
  AccountID: string;

  @Field(() => String)
  OldName: string;

  @Field(() => String)
  NewName: string;
}

@InputType()
export class CopyStorageObjectInput {
  @Field(() => String)
  AccountID: string;

  @Field(() => String)
  SourceName: string;

  @Field(() => String)
  DestinationName: string;
}

@InputType()
export class CreateDirectoryInput {
  @Field(() => String)
  AccountID: string;

  @Field(() => String)
  Path: string;
}

@InputType()
export class CopyObjectBetweenAccountsInput {
  @Field(() => String)
  SourceAccountID: string;

  @Field(() => String)
  DestinationAccountID: string;

  @Field(() => String)
  SourcePath: string;

  @Field(() => String)
  DestinationPath: string;
}

@ObjectType()
export class CopyObjectBetweenAccountsPayload {
  @Field(() => Boolean)
  success: boolean;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => String)
  message: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => Int, { nullable: true })
  bytesTransferred?: number;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => String)
  sourceAccount: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => String)
  destinationAccount: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => String)
  sourcePath: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => String)
  destinationPath: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query
}

@InputType()
export class SearchAcrossAccountsInput {
  @Field(() => [String])
  AccountIDs: string[];

  @Field(() => String)
  Query: string;

  @Field(() => Int, { nullable: true })
  MaxResultsPerAccount?: number;

  @Field(() => [String], { nullable: true })
  FileTypes?: string[];

  @Field(() => Boolean, { nullable: true })
  SearchContent?: boolean;
}

@ObjectType()
export class FileSearchResultPayload {
  @Field(() => String)
  path: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => String)
  name: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => Int)
  size: number;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => String)
  contentType: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => String)
  lastModified: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => Number, { nullable: true })
  relevance?: number;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => String, { nullable: true })
  excerpt?: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => Boolean, { nullable: true })
  matchInFilename?: boolean;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => String, { nullable: true })
  objectId?: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query
}

@ObjectType()
export class AccountSearchResultPayload {
  @Field(() => String)
  accountID: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => String)
  accountName: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => Boolean)
  success: boolean;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => String, { nullable: true })
  errorMessage?: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => [FileSearchResultPayload])
  results: FileSearchResultPayload[];  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => Int, { nullable: true })
  totalMatches?: number;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => Boolean)
  hasMore: boolean;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => String, { nullable: true })
  nextPageToken?: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query
}

@ObjectType()
export class SearchAcrossAccountsPayload {
  @Field(() => [AccountSearchResultPayload])
  accountResults: AccountSearchResultPayload[];  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => Int)
  totalResultsReturned: number;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => Int)
  successfulAccounts: number;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

  @Field(() => Int)
  failedAccounts: number;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query
}

/**
 * Result of {@link FileResolver.GetFileContents} — the bytes of an `MJ: Files` record returned as
 * base64, read server-side through authenticated MJStorage (never a public pre-signed link).
 */
@ObjectType()
export class FileContentsResult {
  @Field(() => Boolean)
  Success: boolean;

  @Field(() => String, { nullable: true })
  Base64?: string;

  @Field(() => String, { nullable: true })
  MimeType?: string;

  @Field(() => String, { nullable: true })
  ErrorMessage?: string;
}

/**
 * Result of {@link FileResolver.CreateMediaAccessToken} — a short-lived signed token plus the
 * authenticated streaming URL the browser hands to a `<audio>`/`<video>` element. The token is
 * minted only after a per-user permission check on the `MJ: Files` row; the `/media/:fileId`
 * route re-verifies it (signature + expiry + file match) on each Range request.
 */
@ObjectType()
export class MediaAccessTokenResult {
  @Field(() => Boolean)
  Success: boolean;

  @Field(() => String, { nullable: true })
  Token?: string;

  @Field(() => String, { nullable: true })
  Url?: string;

  @Field(() => Date, { nullable: true })
  ExpiresAt?: Date;

  /**
   * The file's MIME type (from the already-loaded `MJ: Files` row). Lets the wrapper choose
   * `<audio>` vs `<video>` WITHOUT re-downloading any bytes; the stream itself sets Content-Type.
   */
  @Field(() => String, { nullable: true })
  MimeType?: string;

  /**
   * Optional precomputed waveform peaks (normalized `0..1`, one per rendered bar) read from a
   * `peaks.json` sidecar that sits beside the file in storage. When present, the player renders the
   * real waveform instantly with NO client-side fetch/decode of the audio. Best-effort: a missing or
   * malformed sidecar simply omits this field — it never blocks token minting or fails the mutation.
   */
  @Field(() => [Float], { nullable: true })
  Peaks?: number[];

  @Field(() => String, { nullable: true })
  ErrorMessage?: string;
}

/** The failure reported for an account `SearchAcrossAccounts` refuses — the same whether it is restricted or does not exist. */
const SEARCH_ACCOUNT_REFUSED_MESSAGE = 'Access denied: you do not have access to this storage account or it does not exist.';

@Resolver(MJFile_)
export class FileResolver extends FileResolverBase {
  /**
   * Mints a short-lived signed media-access token for an `MJ: Files` record and returns the
   * authenticated streaming URL (`<publicBase>/media/<fileId>?token=<token>`). Permission-gated
   * IDENTICALLY to {@link GetFileContents}: the file is loaded under the CALLING USER's context, so
   * MJ row-level security determines access. The returned token is the capability — the streaming
   * route re-verifies it without re-checking row-level access. Never throws to the client.
   *
   * @param fileId The `MJ: Files` id to grant streaming access to.
   * @returns `{ Success, Token?, Url?, ExpiresAt?, ErrorMessage? }`.
   */
  @Mutation(() => MediaAccessTokenResult)
  async CreateMediaAccessToken(@Arg('fileId', () => String) fileId: string, @Ctx() context: AppContext): Promise<MediaAccessTokenResult> {
    try {
      const provider = GetReadOnlyProvider(context.providers, { allowFallbackToReadWrite: true });
      const contextUser = this.GetUserFromPayload(context.userPayload);

      if (contextUser.IsMagicLinkAnonymous && contextUser.MagicLinkScope?.ResourceType === 'Artifacts') {
        return { Success: false, ErrorMessage: 'Use the guest share media grant.' };
      }
      // Permission gate: load the file under the USER's context. A failed load means the file
      // does not exist OR the user lacks read access under MJ row-level security.
      const fileEntity = await provider.GetEntityObject<MJFileEntity>('MJ: Files', contextUser);
      const loaded = await fileEntity.Load(fileId);
      if (!loaded) {
        return { Success: false, ErrorMessage: 'You do not have access to this file or it does not exist.' };
      }
      // Storage gate: the token is the capability the /media route honours, so it is minted only when the caller may read
      // the account the row's provider resolves to and every row tracking the object (throws — caught below).
      const resolved = await this.assertFileObjectAccess(fileEntity, 'Read', contextUser, provider);

      // Access authorized — mint the capability token, preserving any per-session principal context
      // (synthesized anonymous guest roles, MagicLinkScope, widget/tenant/API-key scope) so
      // GET /media/:fileId reconstructs the identical principal on initial and 60s re-checks.
      const sessionContext = ExtractMediaAccessSessionContext(contextUser);
      const { Token, ExpiresAt } = MediaAccessKeyManager.Instance.Sign(fileId, contextUser.ID, undefined, sessionContext);
      const fileNameSuffix = fileEntity.Name ? `/${encodeURIComponent(fileEntity.Name)}` : '';
      const url = ApiRoute(`/media/${encodeURIComponent(fileId)}${fileNameSuffix}?token=${encodeURIComponent(Token)}`, { absolute: true });

      // Best-effort: surface precomputed waveform peaks from a peaks.json sidecar beside the file, so
      // the player renders the real waveform instantly without fetching/decoding the audio. Never
      // blocks token minting — any failure just omits Peaks.
      const peaks = await this.tryReadPeaksSidecar(fileEntity, resolved?.Driver);

      return { Success: true, Token, Url: url, ExpiresAt, MimeType: fileEntity.ContentType ?? undefined, Peaks: peaks };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      LogError(`CreateMediaAccessToken failed (file ${fileId}): ${message}`);
      return { Success: false, ErrorMessage: message };
    }
  }

  /**
   * Best-effort read of a `peaks.json` waveform sidecar that sits in the SAME storage folder as the
   * given file (a JSON array of normalized `0..1` numbers, written at capture time). Derives the
   * folder from the file's `ProviderKey` (strips the final path segment), reads `<folder>/peaks.json`
   * through the file's own storage driver — the one {@link assertFileObjectAccess} resolved, so the account is already
   * gated — parses + validates it, and returns sanitized peaks. Returns `undefined` on ANY failure (no ProviderKey, no
   * driver, no sidecar, parse error, garbage) — the caller treats peaks as a pure optimization and must never let a
   * sidecar problem affect token minting.
   *
   * @param file The already-loaded (under the user's context) `MJ: Files` row.
   * @param driver The gated driver for the file's account, or undefined when the provider has none.
   * @returns Sanitized `0..1` peaks (length-capped), or `undefined`.
   */
  private async tryReadPeaksSidecar(file: MJFileEntity, driver: FileStorageBase | undefined): Promise<number[] | undefined> {
    try {
      // The sidecar lives next to the recording: replace the final path segment with peaks.json.
      const sidecarPath = DeriveSidecarPath(file.ProviderKey);
      if (!sidecarPath || !driver) {
        return undefined;
      }
      const bytes = await driver.GetObject({ fullPath: sidecarPath });
      if (!bytes || bytes.length === 0) {
        return undefined;
      }
      return ParsePeaksSidecar(bytes);
    } catch {
      // No sidecar / unreadable / parse failure — peaks are optional, never surface the error.
      return undefined;
    }
  }

  /**
   * Builds UserContextOptions for storage operations that may require OAuth authentication.
   * This passes the current user's ID and context to allow the storage utilities to
   * load user-specific OAuth tokens for providers like Google Drive.
   */
  private buildUserContext(context: AppContext): UserContextOptions {
    const user = this.GetUserFromPayload(context.userPayload);
    return {
      userID: user.ID,
      contextUser: user,
    };
  }

  /**
   * Builds ExtendedUserContextOptions that includes the account entity for enterprise model.
   * This is required for OAuth providers using the Credential Engine to decrypt credentials.
   */
  private buildExtendedUserContext(context: AppContext, accountEntity: MJFileStorageAccountEntity): ExtendedUserContextOptions {
    const user = this.GetUserFromPayload(context.userPayload);
    return {
      userID: user.ID,
      contextUser: user,
      accountEntity,
    };
  }

  /**
   * The storage-account gate. Every route keyed by a client-supplied account ID runs it FIRST — before the account is
   * loaded and before any driver call. Throws `StorageAccountAccessDeniedError` ("You do not have access to this storage
   * account or it does not exist.") unless the caller may use the account for `access`, evaluated per call against
   * `MJ: File Storage Account Permissions` by `StorageAccessEvaluator` (`@memberjunction/storage`). An unknown account
   * gets the same refusal, so the error never reveals whether an account ID is real.
   */
  private async assertAccountAccess(accountId: string, access: StorageAccountAccess, context: AppContext): Promise<void> {
    const md = GetReadOnlyProvider(context.providers, { allowFallbackToReadWrite: true });
    const user = this.GetUserFromPayload(context.userPayload);
    await StorageAccessEvaluator.Instance.AssertAccountAccess(accountId, user, access, md);
  }

  /**
   * The tracked-file rule for an account-keyed route: when any of `objectNames` in the account backs an `MJ: Files` row,
   * the caller must be able to read that row — the rule {@link GetFileContents} applies to a file ID — else this throws
   * `TrackedFileAccessDeniedError` ("You do not have access to this file or it does not exist."). Keys are compared the
   * way the account's driver addresses them (`FileStorageBase.NormalizeObjectKey`) and case-insensitively; a key whose
   * meaning depends on the provider (`..`, `\`, `%2F`, ...) is refused outright. Applied to every object a route reads
   * or signs, and to every object it overwrites, moves or deletes — the minimum for a write is that the caller may read
   * what it replaces. An object no row tracks is governed by the account gate, which the caller has already passed.
   */
  private async assertTrackedObjectReadable(accountId: string, objectNames: string[], user: UserInfo, md: IMetadataProvider): Promise<void> {
    const providerID = await this.accountProviderID(accountId, user, md);
    const driver = await FileStorageEngine.Instance.GetDriver(accountId, user);
    await StorageAccessEvaluator.Instance.AssertTrackedObjectsReadable(providerID, objectNames, user, md, driver);
  }

  /**
   * The storage gate for a route that goes from an `MJ: Files` row (already loaded as the caller) to its object: the
   * account the row's provider resolves to must allow `access`, and every row tracking the object must be readable by
   * the caller (`FileStorageEngine.ResolveFileObject`) — so a row whose client-written `ProviderID`/`ProviderKey`/`Name`
   * aliases someone else's object is refused. `extraKeys` (a rename target) get the tracked-file rule too. When the
   * provider has no storage account the legacy env-configured driver serves the row; there is no account to gate, so the
   * tracked-file rule alone applies. Returns the resolved object, or `null` in that legacy case.
   */
  private async assertFileObjectAccess(
    file: StorageFileLocation,
    access: StorageAccountAccess,
    user: UserInfo,
    md: IMetadataProvider,
    extraKeys: string[] = [],
  ): Promise<ResolvedFileObject | null> {
    const location: StorageFileLocation = { ProviderID: file.ProviderID, ProviderKey: file.ProviderKey ?? null, Name: file.Name };
    const resolved = await FileStorageEngine.Instance.ResolveFileObject(location, user, access, md);
    const keys = resolved ? extraKeys : [StorageObjectKeyOf(location), ...extraKeys];
    if (keys.length > 0) {
      await StorageAccessEvaluator.Instance.AssertTrackedObjectsReadable(file.ProviderID, keys, user, md, resolved?.Driver);
    }
    return resolved;
  }

  /**
   * The storage provider ID of an account the caller has already passed the gate for, from the engine's cache (refreshed
   * once on a miss). Refuses like the gate when the account still cannot be found.
   */
  private async accountProviderID(accountId: string, user: UserInfo, md: IMetadataProvider): Promise<string> {
    await FileStorageEngine.Instance.Config(false, user, md);
    let account = FileStorageEngine.Instance.GetAccountById(accountId);
    if (!account) {
      await FileStorageEngine.Instance.RefreshAfterMiss(md);
      account = FileStorageEngine.Instance.GetAccountById(accountId);
    }
    if (!account) {
      throw new StorageAccountAccessDeniedError();
    }
    return account.ProviderID;
  }

  /**
   * Loads a FileStorageAccount and its associated FileStorageProvider.
   * This is the standard way to get provider information in the enterprise model.
   * @param accountId The ID of the FileStorageAccount
   * @param context The AppContext containing provider info
   * @returns Object containing both the account and provider entities
   */
  private async loadAccountAndProvider(
    accountId: string,
    context: AppContext,
  ): Promise<{ account: MJFileStorageAccountEntity; provider: MJFileStorageProviderEntity }> {
    const md = GetReadOnlyProvider(context.providers, { allowFallbackToReadWrite: true });
    const user = this.GetUserFromPayload(context.userPayload);

    // Load the account entity
    const account = await md.GetEntityObject<MJFileStorageAccountEntity>('MJ: File Storage Accounts', user);
    const loaded = await account.Load(accountId);
    if (!loaded) {
      throw new Error(`Storage account with ID ${accountId} not found`);
    }

    // Load the provider entity from the account's ProviderID
    const provider = await md.GetEntityObject<MJFileStorageProviderEntity>('MJ: File Storage Providers', user);
    await provider.Load(account.ProviderID);

    return { account, provider };
  }

  /**
   * Legacy file upload path — used by the `<mj-files-file-upload>` Angular component.
   * Creates a File entity record in the database AND generates a pre-authenticated upload URL.
   * The client then PUTs the file binary directly to that URL.
   *
   * Driver initialization: uses `buildUserContext()` (no storage account). The driver
   * initializes from environment variables (e.g. STORAGE_AZURE_ACCOUNT_NAME, STORAGE_DROPBOX_ACCESS_TOKEN).
   *
   * Input: `ProviderID` identifies which storage provider to use.
   * Returns: `{ File, UploadUrl, NameExists }` — the persisted File record, upload URL, and duplicate check.
   *
   * @see CreatePreAuthUploadUrl for the enterprise storage-account-based path (used by File Browser).
   */
  @Mutation(() => CreateFilePayload)
  async CreateFile(@Arg('input', () => CreateMJFileInput) input: CreateMJFileInput, @Ctx() context: AppContext, @PubSub() pubSub: PubSubEngine) {
    const provider = GetReadOnlyProvider(context.providers, { allowFallbackToReadWrite: true });
    const user = this.GetUserFromPayload(context.userPayload);
    const fileEntity = await provider.GetEntityObject<MJFileEntity>('MJ: Files', user);
    const providerEntity = await provider.GetEntityObject<MJFileStorageProviderEntity>('MJ: File Storage Providers', user);
    fileEntity.CheckPermissions(EntityPermissionType.Create, true);
    // Field-level security: refuse a key the caller may not read, or that names no field, before anything else
    AssertClientInputWritableForUser(fileEntity.EntityInfo, { ...input }, user);

    // The upload URL signs an overwrite of `Name` (and the row will point at `ProviderKey`): Write on the account the
    // provider resolves to, and the tracked-file rule on both keys, as for every other route that writes an object.
    const location: StorageFileLocation = { ProviderID: input.ProviderID ?? '', ProviderKey: null, Name: input.Name ?? '' };
    await this.assertFileObjectAccess(location, 'Write', user, provider, input.ProviderKey ? [input.ProviderKey] : []);

    const [sameName] = await this.findBy(provider, 'MJ: Files', { Name: input.Name, ProviderID: input.ProviderID }, context.userPayload.userRecord);
    const NameExists = Boolean(sameName);

    const success = fileEntity.NewRecord(FieldValueCollection.FromObject({ ...input, Status: 'Pending' }));

    // If there's a problem creating the file record, the base resolver will return null
    if (!success) {
      return null;
    }

    // Create the upload URL and get the record updates (provider key, content type, etc)
    const userContext = this.buildUserContext(context);
    const { updatedInput, UploadUrl } = await createUploadUrl(providerEntity, fileEntity as unknown as { ID: string; Name: string; ProviderID: string; ContentType?: string; ProviderKey?: string }, userContext);

    // Save the file record with the updated input
    const mapper = new FieldMapper();
    fileEntity.SetMany(mapper.ReverseMapFields({ ...updatedInput }), true, false);
    const saved = await fileEntity.Save();
    if (!saved) {
      console.error('[CreateFile] File save failed:', fileEntity.LatestResult?.CompleteMessage);
    }
    const File = this.fileResponse(fileEntity, user, provider);

    return { File, UploadUrl, NameExists };
  }

  /**
   * Direct server-side file upload using MJ Storage subsystem.
   * Uploads file contents directly via the configured storage driver (Box, Azure, S3, Google Drive, Dropbox, etc.)
   * and creates/persists the MJ: Files database record.
   */
  @Mutation(() => UploadStorageFilePayload)
  async UploadStorageFile(
    @Arg('input', () => UploadStorageFileInput) input: UploadStorageFileInput,
    @Ctx() context: AppContext
  ): Promise<UploadStorageFilePayload> {
    try {
      const provider = GetReadOnlyProvider(context.providers, { allowFallbackToReadWrite: true });
      const user = this.GetUserFromPayload(context.userPayload);

      // Permission check on MJ: Files
      const fileEntity = await provider.GetEntityObject<MJFileEntity>('MJ: Files', user);
      fileEntity.CheckPermissions(EntityPermissionType.Create, true);

      // Write gate on the account the upload lands in — before the staged upload is consumed or any driver is touched.
      // With no account at all there is nothing to gate; UploadFile then refuses with its documented error.
      const targetAccountId = await this.resolveUploadAccountId(input.AccountID, user, provider);
      if (targetAccountId) {
        await this.assertAccountAccess(targetAccountId, 'Write', context);
      }

      let buffer: Buffer;
      let fileName: string = input.FileName || 'file';
      let mimeType: string = input.MimeType || 'application/octet-stream';

      if (input.UploadToken) {
        const staged = UploadTokenManager.Instance.Consume(input.UploadToken, user.ID);
        if (!staged) {
          return {
            Success: false,
            ErrorMessage: 'Upload token is invalid, expired, or has already been used.',
          };
        }
        buffer = staged.buffer;
        fileName = input.FileName || staged.fileName || 'file';
        mimeType = input.MimeType || staged.mimeType || 'application/octet-stream';
      } else if (input.Base64Data) {
        buffer = Buffer.from(input.Base64Data, 'base64');
      } else {
        return {
          Success: false,
          ErrorMessage: 'Either UploadToken or Base64Data must be provided.',
        };
      }

      const uploadResult = await FileStorageEngine.Instance.UploadFile({
        content: buffer,
        fileName,
        mimeType,
        contextUser: user,
        storageAccountId: targetAccountId,
        categoryID: input.CategoryID,
        description: input.Description,
        pathPrefix: input.PathPrefix,
        provider,
      });

      const loaded = await fileEntity.Load(uploadResult.FileID);
      const File = loaded ? (this.fileResponse(fileEntity, user, provider) as unknown as MJFile_) : undefined;

      return {
        Success: true,
        FileID: uploadResult.FileID,
        File,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      LogError(`UploadStorageFile failed for '${input.FileName}': ${message}`);
      return {
        Success: false,
        ErrorMessage: message,
      };
    }
  }

  /**
   * The file record for a response: its field values as the caller may read them, in GraphQL field
   * names. The record was just saved or reloaded, and a save re-reads the whole row.
   */
  private fileResponse(fileEntity: ProjectableEntityObject, user: UserInfo, provider: IMetadataProvider): Record<string, unknown> {
    return new FieldMapper().MapFields({ ...ProjectEntityObjectForCaller(fileEntity, user, provider) });
  }

  /**
   * The account an upload will land in: the requested one, else the engine's default (the first active account) —
   * returned as an explicit ID so the account the gate checks is the account `UploadFile` uses. A requested ID is
   * returned as-is: the gate refuses an unknown one without revealing that it does not exist, and `UploadFile` refreshes
   * the engine's cache itself when a permitted account is missing from it.
   */
  private async resolveUploadAccountId(accountId: string | undefined, user: UserInfo, md: IMetadataProvider): Promise<string | undefined> {
    if (accountId) {
      return accountId;
    }
    await FileStorageEngine.Instance.Config(false, user, md);
    return FileStorageEngine.Instance.ResolveStorageAccount()?.account.ID;
  }

  @FieldResolver(() => String)
  async DownloadUrl(@Root() file: MJFile_, @Ctx() context: AppContext) {
    const md = GetReadOnlyProvider(context.providers, { allowFallbackToReadWrite: true });
    const user = this.GetUserFromPayload(context.userPayload);
    const fileEntity = await md.GetEntityObject<MJFileEntity>('MJ: Files', user);
    fileEntity.CheckPermissions(EntityPermissionType.Read, true);

    // Storage gate: Read on the account the row's provider resolves to, and the tracked-file rule on its object
    const location: StorageFileLocation = { ProviderID: file.ProviderID, ProviderKey: file.ProviderKey ?? null, Name: file.Name ?? '' };
    const resolved = await this.assertFileObjectAccess(location, 'Read', user, md);
    if (resolved) {
      return await resolved.Driver.CreatePreAuthDownloadUrl(resolved.ObjectKey);
    }

    const providerEntity = await md.GetEntityObject<MJFileStorageProviderEntity>('MJ: File Storage Providers', user);
    await providerEntity.Load(file.ProviderID);

    const userContext = this.buildUserContext(context);
    const url = await createDownloadUrl(providerEntity, StorageObjectKeyOf(file), userContext);

    return url;
  }

  /**
   * Returns an `MJ: Files` record's bytes as base64, read server-side through authenticated MJStorage
   * (`GetObject`) — NOT a public pre-signed link. Permission-gated: the file is first loaded under the
   * calling user's context, so MJ row-level security determines access; then the storage gate
   * ({@link assertFileObjectAccess}) requires Read on the account the row's provider resolves to and refuses an object
   * another row tracks when the caller cannot read that row. Never throws to the client.
   *
   * @param fileId The `MJ: Files` id whose bytes to return.
   * @returns `{ Success, Base64?, MimeType?, ErrorMessage? }`.
   */
  @Query(() => FileContentsResult)
  async GetFileContents(@Arg('fileId', () => String) fileId: string, @Ctx() context: AppContext): Promise<FileContentsResult> {
    try {
      const provider = GetReadOnlyProvider(context.providers, { allowFallbackToReadWrite: true });
      const contextUser = this.GetUserFromPayload(context.userPayload);

      // Permission gate FIRST: load the file record under the USER's context. A failed load means the
      // file does not exist OR the user lacks read access under MJ row-level security.
      const fileEntity = await provider.GetEntityObject<MJFileEntity>('MJ: Files', contextUser);
      const loaded = await fileEntity.Load(fileId);
      if (!loaded) {
        return { Success: false, ErrorMessage: 'You do not have access to this file or it does not exist.' };
      }

      // Storage gate, then read the bytes via authenticated MJStorage (server-side GetObject on the file's own account).
      // A refusal throws and is reported below; a row whose provider has no account has no bytes to read.
      const resolved = await this.assertFileObjectAccess(fileEntity, 'Read', contextUser, provider);
      const bytes = resolved ? await resolved.Driver.GetObject({ fullPath: resolved.ObjectKey }) : null;
      if (!bytes || bytes.length === 0) {
        return { Success: false, ErrorMessage: 'The file could not be read from storage.' };
      }

      return {
        Success: true,
        Base64: bytes.toString('base64'),
        MimeType: fileEntity.ContentType ?? undefined,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      LogError(`GetFileContents failed (file ${fileId}): ${message}`);
      return { Success: false, ErrorMessage: message };
    }
  }

  @Mutation(() => MJFile_)
  async UpdateFile(@Arg('input', () => UpdateMJFileInput) input: UpdateMJFileInput, @Ctx() context: AppContext, @PubSub() pubSub: PubSubEngine) {
    // if the name is changing, rename the target object as well
    const md = GetReadOnlyProvider(context.providers, { allowFallbackToReadWrite: true });
    const user = this.GetUserFromPayload(context.userPayload);
    const fileEntity = await md.GetEntityObject<MJFileEntity>('MJ: Files', user);
    fileEntity.CheckPermissions(EntityPermissionType.Update, true);

    const loaded = await fileEntity.Load(input.ID);
    if (!loaded) {
      throw new Error(`File ${input.ID} not found or access denied`);
    }

    if (fileEntity.Name !== input.Name) {
      // Renaming moves the object: Write on its account, and the tracked-file rule on the object and the new name
      await this.assertFileObjectAccess(fileEntity, 'Write', user, md, [fileEntity.Name, input.Name]);
      const providerEntity = await md.GetEntityObject<MJFileStorageProviderEntity>('MJ: File Storage Providers', user);
      const providerLoaded = await providerEntity.Load(fileEntity.ProviderID);
      if (!providerLoaded) {
        throw new Error('File storage provider not found or access denied');
      }

      const userContext = this.buildUserContext(context);
      const success = await moveObject(providerEntity, fileEntity.Name, input.Name, userContext);
      if (!success) {
        throw new Error('Error updating object name');
      }
    }

    const updatedFile = await super.UpdateMJFile(input, context, pubSub);
    return updatedFile;
  }

  @Mutation(() => MJFile_)
  async DeleteFile(
    @Arg('ID', () => String) ID: string,
    @Arg('options___', () => DeleteOptionsInput) options: DeleteOptionsInput,
    @Ctx() context: AppContext,
    @PubSub() pubSub: PubSubEngine,
  ) {
    const md = GetReadOnlyProvider(context.providers, { allowFallbackToReadWrite: true });
    const userInfo = this.GetUserFromPayload(context.userPayload);

    const fileEntity = await md.GetEntityObject<MJFileEntity>('MJ: Files', userInfo);
    const loaded = await fileEntity.Load(ID);
    if (!loaded) {
      return null;
    }
    fileEntity.CheckPermissions(EntityPermissionType.Delete, true);

    // Only delete the object from the provider if it's actually been uploaded — after the storage gate: Write on its
    // account, and no other row the caller cannot read may track the object (a row can alias another row's object)
    if (fileEntity.Status === 'Uploaded') {
      await this.assertFileObjectAccess(fileEntity, 'Write', userInfo, md);
      const providerEntity = await md.GetEntityObject<MJFileStorageProviderEntity>('MJ: File Storage Providers', userInfo);
      const providerLoaded = await providerEntity.Load(fileEntity.ProviderID);
      if (!providerLoaded) {
        throw new Error('File storage provider not found or access denied');
      }
      const userContext = this.buildUserContext(context);
      await deleteObject(providerEntity, StorageObjectKeyOf(fileEntity), userContext);
    }

    return super.DeleteMJFile(ID, options, context, pubSub);
  }

  @Query(() => StorageListResult)
  async ListStorageObjects(@Arg('input', () => ListStorageObjectsInput) input: ListStorageObjectsInput, @Ctx() context: AppContext) {
    console.log('[FileResolver] ListStorageObjects called with:', {
      AccountID: input.AccountID,
      Prefix: input.Prefix,
      Delimiter: input.Delimiter,
    });

    const md = GetReadOnlyProvider(context.providers, { allowFallbackToReadWrite: true });
    const user = this.GetUserFromPayload(context.userPayload);

    // Account gate first — before the account is loaded or any driver is touched
    await this.assertAccountAccess(input.AccountID, 'Read', context);

    // Load the account and its provider
    const { account, provider: providerEntity } = await this.loadAccountAndProvider(input.AccountID, context);

    console.log('[FileResolver] Provider loaded:', {
      Name: providerEntity.Name,
      ServerDriverKey: providerEntity.ServerDriverKey,
      HasConfiguration: !!providerEntity.Configuration,
    });

    // Check permissions - user must have read access to Files entity
    const fileEntity = await md.GetEntityObject<MJFileEntity>('MJ: Files', user);
    fileEntity.CheckPermissions(EntityPermissionType.Read, true);

    // Call the storage provider to list objects with extended user context (includes account for credential lookup)
    const userContext = this.buildExtendedUserContext(context, account);
    const result = await listObjects(providerEntity, input.Prefix, input.Delimiter || '/', userContext);

    console.log('[FileResolver] listObjects result:', {
      objectsCount: result.objects.length,
      prefixesCount: result.prefixes.length,
      objects: result.objects.map((o) => ({ name: o.name, isDirectory: o.isDirectory })),
      prefixes: result.prefixes,
    });

    // Drop objects behind an MJ: Files row the caller cannot read — a listing never names a tracked object the caller
    // is refused — then convert Date objects to ISO strings for GraphQL
    const visible = await this.dropUnreadableListedObjects(input.AccountID, result.objects, user, md);
    const objects = visible.map((obj) => ({
      ...obj,
      lastModified: obj.lastModified.toISOString(),
    }));

    return {
      objects,
      prefixes: result.prefixes,
    };
  }

  @RefuseImpersonationSessions()
  @Query(() => String)
  async CreatePreAuthDownloadUrl(@Arg('input', () => CreatePreAuthDownloadUrlInput) input: CreatePreAuthDownloadUrlInput, @Ctx() context: AppContext) {
    AssertNotImpersonationSession(context.userPayload, 'CreatePreAuthDownloadUrl');
    const md = GetReadOnlyProvider(context.providers, { allowFallbackToReadWrite: true });
    const user = this.GetUserFromPayload(context.userPayload);

    // Check permissions
    const fileEntity = await md.GetEntityObject<MJFileEntity>('MJ: Files', user);
    fileEntity.CheckPermissions(EntityPermissionType.Read, true);

    // Account gate, then — when the object backs an MJ: Files row — that row must be readable by the caller
    await this.assertAccountAccess(input.AccountID, 'Read', context);
    await this.assertTrackedObjectReadable(input.AccountID, [input.ObjectName], user, md);

    await FileStorageEngine.Instance.Config(false, user, md);
    const driver = await FileStorageEngine.Instance.GetDriver(input.AccountID, user);
    const downloadUrl = await driver.CreatePreAuthDownloadUrl(input.ObjectName);
    return downloadUrl;
  }

  /**
   * Enterprise file upload path — used by the File Browser UI.
   * Generates a pre-authenticated upload URL only (does NOT create a File entity record).
   * The client handles the upload directly to the storage provider via the returned URL.
   *
   * Driver initialization: uses `buildExtendedUserContext()` with a FileStorageAccount entity.
   * Credentials are loaded from the Credential Engine (encrypted in the database), with
   * automatic token refresh for OAuth providers like Dropbox and Box.com.
   *
   * Input: `AccountID` identifies which storage account (and its linked provider/credentials) to use.
   * Returns: `{ UploadUrl, ProviderKey }` — the pre-authenticated URL and optional provider key.
   *
   * @see CreateFile for the legacy path that also creates a File entity record.
   */
  @Mutation(() => CreatePreAuthUploadUrlPayload)
  async CreatePreAuthUploadUrl(
    @Arg('input', () => CreatePreAuthUploadUrlInput) input: CreatePreAuthUploadUrlInput,
    @Ctx() context: AppContext
  ): Promise<CreatePreAuthUploadUrlPayload> {
    const md = GetReadOnlyProvider(context.providers, { allowFallbackToReadWrite: true });
    const user = this.GetUserFromPayload(context.userPayload);

    // Check permissions
    const fileEntity = await md.GetEntityObject<MJFileEntity>('MJ: Files', user);
    fileEntity.CheckPermissions(EntityPermissionType.Create, true);
    await this.assertAccountAccess(input.AccountID, 'Write', context);
    // An upload URL can overwrite: the caller must be able to read any MJ: Files row that tracks the target
    await this.assertTrackedObjectReadable(input.AccountID, [input.ObjectName], user, md);

    await FileStorageEngine.Instance.Config(false, user, md);
    const driver = await FileStorageEngine.Instance.GetDriver(input.AccountID, user);
    if (!driver.SupportsPreAuthUpload) {
      throw new Error(`Storage provider '${driver.constructor.name}' does not support pre-authenticated direct uploads.`);
    }

    const result = await driver.CreatePreAuthUploadUrl(input.ObjectName);

    return {
      UploadUrl: result.UploadUrl,
      ProviderKey: result.ProviderKey,
    };
  }

  /**
   * Mints a cryptographically signed, short-lived media-upload token for staging raw binary files.
   * Checks user permissions on `MJ: Files` before issuing.
   */
  @Mutation(() => CreateUploadStageTokenPayload)
  async CreateUploadStageToken(
    @Ctx() context: AppContext
  ): Promise<CreateUploadStageTokenPayload> {
    try {
      const provider = GetReadOnlyProvider(context.providers, { allowFallbackToReadWrite: true });
      const user = this.GetUserFromPayload(context.userPayload);

      // Permission check on MJ: Files
      const fileEntity = await provider.GetEntityObject<MJFileEntity>('MJ: Files', user);
      fileEntity.CheckPermissions(EntityPermissionType.Create, true);

      const mint = MediaAccessKeyManager.Instance.SignUpload(user.ID);

      return {
        Success: true,
        Token: mint.Token,
        Url: ApiRoute('/media/upload-stage'),
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        Success: false,
        ErrorMessage: message,
      };
    }
  }

  @Mutation(() => Boolean)
  async DeleteStorageObject(@Arg('input', () => DeleteStorageObjectInput) input: DeleteStorageObjectInput, @Ctx() context: AppContext) {
    const md = GetReadOnlyProvider(context.providers, { allowFallbackToReadWrite: true });
    const user = this.GetUserFromPayload(context.userPayload);

    // Account gate first — before the account is loaded or any driver is touched
    await this.assertAccountAccess(input.AccountID, 'Write', context);

    // Load the account and its provider
    const { account, provider: providerEntity } = await this.loadAccountAndProvider(input.AccountID, context);

    // Check permissions
    const fileEntity = await md.GetEntityObject<MJFileEntity>('MJ: Files', user);
    fileEntity.CheckPermissions(EntityPermissionType.Delete, true);
    await this.assertTrackedObjectReadable(input.AccountID, [input.ObjectName], user, md);

    // Delete the object with extended user context (includes account for credential lookup)
    const userContext = this.buildExtendedUserContext(context, account);
    const success = await deleteObject(providerEntity, input.ObjectName, userContext);

    return success;
  }

  @Mutation(() => Boolean)
  async MoveStorageObject(@Arg('input', () => MoveStorageObjectInput) input: MoveStorageObjectInput, @Ctx() context: AppContext) {
    const md = GetReadOnlyProvider(context.providers, { allowFallbackToReadWrite: true });
    const user = this.GetUserFromPayload(context.userPayload);

    // Account gate first — before the account is loaded or any driver is touched
    await this.assertAccountAccess(input.AccountID, 'Write', context);

    // Load the account and its provider
    const { account, provider: providerEntity } = await this.loadAccountAndProvider(input.AccountID, context);

    // Check permissions
    const fileEntity = await md.GetEntityObject<MJFileEntity>('MJ: Files', user);
    fileEntity.CheckPermissions(EntityPermissionType.Update, true);
    // A move reads and removes the source and may overwrite the destination: both get the tracked-file rule
    await this.assertTrackedObjectReadable(input.AccountID, [input.OldName, input.NewName], user, md);

    // Move the object with extended user context (includes account for credential lookup)
    const userContext = this.buildExtendedUserContext(context, account);
    const success = await moveObject(providerEntity, input.OldName, input.NewName, userContext);
    return success;
  }

  @Mutation(() => Boolean)
  async CopyStorageObject(@Arg('input', () => CopyStorageObjectInput) input: CopyStorageObjectInput, @Ctx() context: AppContext) {
    const md = GetReadOnlyProvider(context.providers, { allowFallbackToReadWrite: true });
    const user = this.GetUserFromPayload(context.userPayload);

    // Account gate first — a copy within one account writes to it — before the account is loaded or any driver is touched
    await this.assertAccountAccess(input.AccountID, 'Write', context);

    // Load the account and its provider
    const { account, provider: providerEntity } = await this.loadAccountAndProvider(input.AccountID, context);

    // Check permissions - copying requires both read (source) and create (destination)
    const fileEntity = await md.GetEntityObject<MJFileEntity>('MJ: Files', user);
    fileEntity.CheckPermissions(EntityPermissionType.Read, true);
    fileEntity.CheckPermissions(EntityPermissionType.Create, true);
    // A copy of a tracked object is an untracked one the caller could then download, and the destination may be
    // overwritten: both get the tracked-file rule
    await this.assertTrackedObjectReadable(input.AccountID, [input.SourceName, input.DestinationName], user, md);

    // Copy the object with extended user context (includes account for credential lookup)
    const userContext = this.buildExtendedUserContext(context, account);
    const success = await copyObject(providerEntity, input.SourceName, input.DestinationName, userContext);
    return success;
  }

  @Mutation(() => Boolean)
  async CreateDirectory(@Arg('input', () => CreateDirectoryInput) input: CreateDirectoryInput, @Ctx() context: AppContext) {
    const md = GetReadOnlyProvider(context.providers, { allowFallbackToReadWrite: true });
    const user = this.GetUserFromPayload(context.userPayload);

    // Account gate first — before the account is loaded or any driver is touched
    await this.assertAccountAccess(input.AccountID, 'Write', context);

    // Load the account and its provider
    const { account: accountEntity, provider: providerEntity } = await this.loadAccountAndProvider(input.AccountID, context);

    // Check permissions
    const fileEntity = await md.GetEntityObject<MJFileEntity>('MJ: Files', user);
    fileEntity.CheckPermissions(EntityPermissionType.Create, true);

    // Initialize driver via FileStorageEngine (handles credential decryption + token refresh)
    await FileStorageEngine.Instance.Config(false, user);
    const driver = await FileStorageEngine.Instance.GetDriver(accountEntity.ID, user);

    const success = await driver.CreateDirectory(input.Path);
    return success;
  }

  @Mutation(() => CopyObjectBetweenAccountsPayload)
  async CopyObjectBetweenAccounts(
    @Arg('input', () => CopyObjectBetweenAccountsInput) input: CopyObjectBetweenAccountsInput,
    @Ctx() context: AppContext,
  ): Promise<CopyObjectBetweenAccountsPayload> {
    console.log('[FileResolver] CopyObjectBetweenAccounts called:', {
      sourceAccountID: input.SourceAccountID,
      destinationAccountID: input.DestinationAccountID,
      sourcePath: input.SourcePath,
      destinationPath: input.DestinationPath,
    });

    const md = GetReadOnlyProvider(context.providers, { allowFallbackToReadWrite: true });
    const user = this.GetUserFromPayload(context.userPayload);

    // Check permissions - copying requires both read (source) and create (destination)
    const fileEntity = await md.GetEntityObject<MJFileEntity>('MJ: Files', user);
    fileEntity.CheckPermissions(EntityPermissionType.Read, true);
    fileEntity.CheckPermissions(EntityPermissionType.Create, true);

    // Account gates first: read the source, write the destination — before either account is loaded or touched
    await this.assertAccountAccess(input.SourceAccountID, 'Read', context);
    await this.assertAccountAccess(input.DestinationAccountID, 'Write', context);
    // Tracked-file rule on both ends: the source (its copy would be untracked), the destination (it may be overwritten)
    await this.assertTrackedObjectReadable(input.SourceAccountID, [input.SourcePath], user, md);
    await this.assertTrackedObjectReadable(input.DestinationAccountID, [input.DestinationPath], user, md);

    // Load the source account and its provider
    const { account: sourceAccount, provider: sourceProviderEntity } = await this.loadAccountAndProvider(input.SourceAccountID, context);

    // Load the destination account and its provider
    const { account: destAccount, provider: destProviderEntity } = await this.loadAccountAndProvider(input.DestinationAccountID, context);

    // Perform the cross-provider copy with extended user context (includes account for credential lookup)
    const sourceUserContext = this.buildExtendedUserContext(context, sourceAccount);
    const destUserContext = this.buildExtendedUserContext(context, destAccount);
    const result = await copyObjectBetweenProviders(sourceProviderEntity, destProviderEntity, input.SourcePath, input.DestinationPath, {
      sourceUserContext,
      destinationUserContext: destUserContext,
    });

    console.log('[FileResolver] CopyObjectBetweenAccounts result:', result);

    return {
      success: result.success,
      message: result.message,
      bytesTransferred: result.bytesTransferred,
      sourceAccount: sourceAccount.Name,
      destinationAccount: destAccount.Name,
      sourcePath: result.sourcePath,
      destinationPath: result.destinationPath,
    };
  }

  @Query(() => SearchAcrossAccountsPayload)
  async SearchAcrossAccounts(
    @Arg('input', () => SearchAcrossAccountsInput) input: SearchAcrossAccountsInput,
    @Ctx() context: AppContext,
  ): Promise<SearchAcrossAccountsPayload> {
    console.log('[FileResolver] SearchAcrossAccounts called:', {
      accountIDs: input.AccountIDs,
      query: input.Query,
      maxResultsPerAccount: input.MaxResultsPerAccount,
      fileTypes: input.FileTypes,
      searchContent: input.SearchContent,
    });

    const md = GetReadOnlyProvider(context.providers, { allowFallbackToReadWrite: true });
    const user = this.GetUserFromPayload(context.userPayload);

    // Check permissions - searching requires read access
    const fileEntity = await md.GetEntityObject<MJFileEntity>('MJ: Files', user);
    fileEntity.CheckPermissions(EntityPermissionType.Read, true);

    // Account gate BEFORE any driver call: refused accounts are reported as failed and never searched
    const { searchable, refused } = await this.partitionSearchAccounts(input.AccountIDs, user, md);
    const result: MultiAccountSearchResult = searchable.length > 0
      ? await searchAcrossAccounts(searchable, input.Query, {
          maxResultsPerAccount: input.MaxResultsPerAccount,
          fileTypes: input.FileTypes,
          searchContent: input.SearchContent,
          contextUser: user,
        })
      : { accountResults: [], totalResultsReturned: 0, successfulAccounts: 0, failedAccounts: 0 };

    console.log('[FileResolver] SearchAcrossAccounts result:', {
      totalResultsReturned: result.totalResultsReturned,
      successfulAccounts: result.successfulAccounts,
      failedAccounts: result.failedAccounts,
      refusedAccounts: refused.length,
    });

    const kept = await this.dropUnreadableTrackedHits(result.accountResults, user, md);
    return this.toSearchAcrossAccountsPayload(this.inRequestOrder(input.AccountIDs, [...kept, ...refused]));
  }

  /**
   * Per-account results in the order the accounts were requested (each requested ID once), whether searched or refused —
   * so a refused account sits where the caller put it rather than after every searched one.
   */
  private inRequestOrder(requestedIDs: string[], results: AccountSearchResult[]): AccountSearchResult[] {
    const byID = new Map(results.map((r) => [NormalizeUUID(r.accountID), r]));
    const ordered: AccountSearchResult[] = [];
    for (const id of requestedIDs) {
      const result = byID.get(NormalizeUUID(id));
      if (result) {
        ordered.push(result);
        byID.delete(NormalizeUUID(id));
      }
    }
    return [...ordered, ...byID.values()];
  }

  /**
   * Splits the requested accounts into those to search and those refused, before any driver call. An account the
   * caller may not read is refused with {@link SEARCH_ACCOUNT_REFUSED_MESSAGE} — and so is one that does not exist,
   * identically, so the response never reveals which IDs are real. Readable accounts are paired with their provider
   * from the engine's cache (refreshed once if a readable account is missing from it). Duplicate IDs are searched once.
   */
  private async partitionSearchAccounts(
    accountIDs: string[],
    user: UserInfo,
    md: IMetadataProvider,
  ): Promise<{ searchable: AccountSearchInput[]; refused: AccountSearchResult[] }> {
    const readable = await StorageAccessEvaluator.Instance.AccessibleAccountIDs(accountIDs, user, 'Read', md);
    await FileStorageEngine.Instance.Config(false, user, md);
    if ([...readable].some((id) => !FileStorageEngine.Instance.GetAccountWithProvider(id))) {
      await FileStorageEngine.Instance.RefreshAfterMiss(md);
    }

    const searchable: AccountSearchInput[] = [];
    const refused: AccountSearchResult[] = [];
    const seen = new Set<string>();
    for (const requestedID of accountIDs) {
      const key = NormalizeUUID(requestedID);
      if (seen.has(key)) continue;
      seen.add(key);
      const pair = readable.has(key) ? FileStorageEngine.Instance.GetAccountWithProvider(requestedID) : null;
      if (pair) {
        searchable.push({ accountEntity: pair.account, providerEntity: pair.provider });
      } else {
        refused.push(this.refusedAccountResult(requestedID));
      }
    }
    return { searchable, refused };
  }

  /** A failed per-account entry for an account the caller may not search; it names nothing beyond the requested ID. */
  private refusedAccountResult(accountID: string): AccountSearchResult {
    return {
      accountID,
      accountName: '',
      providerID: '',
      providerName: '',
      success: false,
      errorMessage: SEARCH_ACCOUNT_REFUSED_MESSAGE,
      results: [],
      hasMore: false,
    };
  }

  /**
   * Drops search hits that map to an `MJ: Files` row the caller may not read — one batched lookup per account, keyed on
   * each hit's path and provider object ID (`StorageAccessEvaluator.UnreadableTrackedObjectKeys`, compared the way the
   * account's driver addresses keys). Hits no row tracks stay; the account gate governs them.
   *
   * When any hit is dropped, the provider's `totalMatches` (which counted it) and `nextPageToken` (this route takes no
   * page token back) are withheld; `hasMore` is kept. How reliable the mapping is depends on the provider: for
   * object-key stores (S3, Azure Blob, GCS) a hit's path IS the row's `ProviderKey`; for hierarchical providers (Box,
   * Google Drive, Dropbox, SharePoint) a search path may not match the key a row was written with, and such a miss falls
   * back to the account gate. `MJ: Files` rows are keyed by provider, not account, so the lookup errs toward dropping.
   */
  private async dropUnreadableTrackedHits(
    accountResults: AccountSearchResult[],
    user: UserInfo,
    md: IMetadataProvider,
  ): Promise<AccountSearchResult[]> {
    return Promise.all(accountResults.map((ar) => this.dropUnreadableAccountHits(ar, user, md)));
  }

  /** {@link dropUnreadableTrackedHits} for one account's results; if the check cannot run, the account's hits are dropped. */
  private async dropUnreadableAccountHits(ar: AccountSearchResult, user: UserInfo, md: IMetadataProvider): Promise<AccountSearchResult> {
    if (!ar.success || ar.results.length === 0) return ar;
    try {
      const driver = await FileStorageEngine.Instance.GetDriver(ar.accountID, user);
      const keys = ar.results.flatMap((r) => [r.path, r.objectId].filter((k): k is string => !!k));
      const unreadable = await StorageAccessEvaluator.Instance.UnreadableTrackedObjectKeys(ar.providerID, keys, user, md, driver);
      const results = ar.results.filter((r) => !unreadable.has(r.path) && !(r.objectId && unreadable.has(r.objectId)));
      return results.length === ar.results.length ? ar : { ...ar, results, totalMatches: undefined, nextPageToken: undefined };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      LogError(`SearchAcrossAccounts: tracked-file check failed for account ${ar.accountID} — its hits are withheld: ${reason}`);
      return { ...ar, results: [], totalMatches: undefined, nextPageToken: undefined };
    }
  }

  /**
   * The listed objects minus those behind an `MJ: Files` row the caller may not read (directories are prefixes, never
   * tracked objects, and are kept). Keys are compared the way the account's driver addresses them.
   */
  private async dropUnreadableListedObjects(
    accountId: string,
    objects: StoredObjectMetadata[],
    user: UserInfo,
    md: IMetadataProvider,
  ): Promise<StoredObjectMetadata[]> {
    const files = objects.filter((o) => !o.isDirectory);
    if (files.length === 0) return objects;
    const providerID = await this.accountProviderID(accountId, user, md);
    const driver = await FileStorageEngine.Instance.GetDriver(accountId, user);
    const unreadable = await StorageAccessEvaluator.Instance.UnreadableTrackedObjectKeys(providerID, files.map((o) => o.fullPath), user, md, driver);
    return objects.filter((o) => o.isDirectory || !unreadable.has(o.fullPath));
  }

  /** Converts per-account results to the GraphQL payload, recomputing the totals from what is actually returned. */
  private toSearchAcrossAccountsPayload(accountResults: AccountSearchResult[]): SearchAcrossAccountsPayload {
    const payloadResults: AccountSearchResultPayload[] = accountResults.map((ar: AccountSearchResult) => ({
      accountID: ar.accountID,
      accountName: ar.accountName,
      success: ar.success,
      errorMessage: ar.errorMessage,
      results: ar.results.map((r: FileSearchResult) => ({
        path: r.path,
        name: r.name,
        size: r.size,
        contentType: r.contentType,
        lastModified: r.lastModified.toISOString(),
        relevance: r.relevance,
        excerpt: r.excerpt,
        matchInFilename: r.matchInFilename,
        objectId: r.objectId,
      })),
      totalMatches: ar.totalMatches,
      hasMore: ar.hasMore,
      nextPageToken: ar.nextPageToken,
    }));

    return {
      accountResults: payloadResults,
      totalResultsReturned: accountResults.reduce((sum, ar) => sum + (ar.success ? ar.results.length : 0), 0),
      successfulAccounts: accountResults.filter((ar) => ar.success).length,
      failedAccounts: accountResults.filter((ar) => !ar.success).length,
    };
  }
}
