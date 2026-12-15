import { MJFileStorageProviderEntity, MJFileStorageAccountEntity } from '@memberjunction/core-entities';
import { MJGlobal, TrimChars } from '@memberjunction/global';
import { LogStatus, UserInfo } from '@memberjunction/core';
import { CredentialEngine } from '@memberjunction/credentials';
import mime from 'mime-types';
import { FileStorageBase, FileSearchOptions, FileSearchResult, StorageProviderConfig } from './generic/FileStorageBase';

/**
 * Callback function called when a new refresh token is issued.
 * This is important for providers like Box that issue new refresh tokens with each refresh.
 */
export type TokenRefreshCallback = (newRefreshToken: string, newAccessToken?: string) => Promise<void>;

/**
 * Configuration for OAuth-enabled storage providers.
 * This is the format expected by the Google Drive and similar OAuth-based drivers.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface OAuthStorageConfig {
  /** OAuth2 Client ID (from app registration) */
  clientID: string;
  /** OAuth2 Client Secret (from app registration) */
  clientSecret: string;
  /** User's OAuth refresh token (long-lived) */
  refreshToken: string;
  /** Optional root folder ID to restrict operations */
  rootFolderID?: string;
  /**
   * Callback called when a new refresh token is issued.
   * Required for providers like Box that issue new refresh tokens with each token refresh.
   */
  onTokenRefresh?: TokenRefreshCallback;
}

/**
 * Options for initializing a storage driver with user-specific credentials.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface UserStorageDriverOptions {
  /** The file storage provider entity */
  providerEntity: MJFileStorageProviderEntity;
  /** The user's ID for loading their OAuth tokens */
  userID: string;
  /** Context user for database operations */
  contextUser: UserInfo;
}

/**
 * Resolves the storage driver registered for a provider's `ServerDriverKey` and instantiates it.
 *
 * This is the ONE place a `ServerDriverKey` becomes a driver object. It exists because the failure
 * mode it replaces was so expensive: `ClassFactory.CreateInstance` does not return `null` for an
 * unregistered key — it falls back to the anchor base class — so an unresolvable key used to yield
 * a `FileStorageBase` whose every method is `undefined`. Nothing complained until some distant
 * subsystem called one, producing `driver.GetObject is not a function` with no mention of storage
 * configuration, the provider, or the key. `TryCreateInstance` reports resolution EXPLICITLY, so a
 * configuration problem is reported here, as a configuration problem, naming the key.
 *
 * @param providerEntity The provider whose `ServerDriverKey` names the driver class.
 * @returns A newly constructed, UNINITIALIZED driver — callers must still `initialize()` it.
 * @throws Error naming the provider, the unresolved `ServerDriverKey`, the keys that ARE
 *         registered, and how to fix it.
 */
export function ResolveStorageDriver(providerEntity: MJFileStorageProviderEntity): FileStorageBase {
  const driverKey = providerEntity.ServerDriverKey;
  const resolution = MJGlobal.Instance.ClassFactory.TryCreateInstance<FileStorageBase>(FileStorageBase, driverKey);
  if (resolution.Resolved && resolution.Instance) {
    return resolution.Instance;
  }

  // The registered-key list is the highest-value part of the diagnostic: a typo'd key and a driver
  // whose module was never imported look identical until you see what the factory actually knows.
  const registeredKeys = Array.from(
    new Set(
      MJGlobal.Instance.ClassFactory.GetAllRegistrations(FileStorageBase)
        .map((r) => r.Key)
        .filter((k): k is string => k != null),
    ),
  ).sort();
  const knownText = registeredKeys.length > 0 ? registeredKeys.map((k) => `'${k}'`).join(', ') : '(none)';

  throw new Error(
    `MJStorage: no file storage driver is registered for ServerDriverKey '${driverKey ?? '(null)'}' ` +
      `(provider "${providerEntity.Name}", ID ${providerEntity.ID}). ` +
      `Registered driver keys: ${knownText}. ` +
      `Fix by either (a) importing the package that declares the driver so its @RegisterClass decorator runs ` +
      `in THIS process — a driver whose module is never imported is never registered — or ` +
      `(b) correcting 'MJ: File Storage Providers'.ServerDriverKey to one of the registered keys above.`,
  );
}

/** @deprecated Use {@link ResolveStorageDriver}. */
export function resolveStorageDriver(providerEntity: MJFileStorageProviderEntity): FileStorageBase {
  return ResolveStorageDriver(providerEntity);
}

/**
 * @deprecated This function is being replaced by the enterprise file storage model.
 * Use FileStorageAccount with Credential Engine instead.
 *
 * Initializes a storage driver with user-specific OAuth credentials.
 * NOTE: This function currently only supports non-OAuth providers.
 * OAuth provider support will be added via the Credential Engine integration.
 *
 * @param options - Configuration options including provider, user ID, and context
 * @returns A promise resolving to an initialized FileStorageBase driver
 * @throws Error if the provider requires OAuth (not yet supported in enterprise model)
 */
export async function initializeDriverWithUserCredentials(options: UserStorageDriverOptions): Promise<FileStorageBase> {
  const { providerEntity } = options;

  // Create the driver instance (throws, naming the key, when the ServerDriverKey resolves to nothing)
  const driver = ResolveStorageDriver(providerEntity);

  // Check if this provider requires OAuth authentication
  if (providerEntity.RequiresOAuth) {
    // TODO: Implement Credential Engine integration for OAuth providers
    // This will load credentials from FileStorageAccount -> Credential
    throw new Error(
      `Provider "${providerEntity.Name}" requires OAuth authentication. ` + `Enterprise OAuth support via Credential Engine is not yet implemented.`,
    );
  } else {
    // Provider doesn't require OAuth - use admin/global configuration
    const configJson = providerEntity.Configuration;
    if (configJson) {
      const config = JSON.parse(configJson);
      await driver.initialize(config);
      console.log(`[initializeDriverWithUserCredentials] Initialized ${providerEntity.Name} with admin configuration`);
    }
  }

  return driver;
}

// TODO: This will be replaced with Credential Engine integration
// The loadUserOAuthCredentials function has been removed as part of the
// enterprise file storage refactoring. Credentials will be loaded from
// the FileStorageAccount -> Credential relationship using the Credential Engine.

/**
 * Options for user context in storage operations.
 * Required for OAuth providers to access user-specific credentials.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface UserContextOptions {
  /** The user's ID for loading their OAuth tokens */
  userID: string;
  /** Context user for database operations */
  contextUser: UserInfo;
}

/**
 * Options for initializing a storage driver with account-based credentials.
 * This is the new enterprise model where credentials are stored in FileStorageAccount.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface AccountStorageDriverOptions {
  /** The file storage account entity (contains CredentialID) */
  accountEntity: MJFileStorageAccountEntity;
  /** The file storage provider entity (contains driver configuration) */
  providerEntity: MJFileStorageProviderEntity;
  /** Context user for database operations and credential access */
  contextUser: UserInfo;
}

/**
 * The configuration values an account's driver is initialized with, and where they came from.
 */
export interface AccountStorageConfig {
  /**
   * Where {@link Values} came from: the account's decrypted Credential, the provider's static `Configuration` JSON, or
   * nothing (the driver then falls back to its own environment variables).
   */
  Source: 'Credential' | 'ProviderConfiguration' | 'None';
  /** The values the driver is initialized with (empty when {@link Source} is `'None'`). */
  Values: Record<string, unknown>;
}

/**
 * Resolves the configuration values an account's storage driver is initialized with: the account's Credential,
 * decrypted, when it has one; else the provider's static `Configuration` JSON; else nothing. It only reads: it
 * decrypts, but never writes.
 *
 * {@link InitializeDriverWithAccountCredentials} initializes drivers from these values. Code that must reach the same
 * storage outside the driver (for example, a media server that writes into the account's bucket) reads them here, so
 * both always agree on which bucket and keys the account means.
 *
 * @param options - The account, its provider, and the user whose access decrypts the credential
 * @returns The values and their source
 * @throws Error when the account names a Credential that does not exist
 */
export async function ResolveAccountStorageConfig(options: AccountStorageDriverOptions): Promise<AccountStorageConfig> {
  const { accountEntity, providerEntity, contextUser } = options;

  if (accountEntity.CredentialID) {
    await CredentialEngine.Instance.Config(false, contextUser);
    const credentialEntity = CredentialEngine.Instance.getCredentialById(accountEntity.CredentialID);
    if (!credentialEntity) {
      throw new Error(`Credential with ID ${accountEntity.CredentialID} not found for account "${accountEntity.Name}"`);
    }
    const resolved = await CredentialEngine.Instance.getCredential(credentialEntity.Name, {
      credentialId: accountEntity.CredentialID,
      contextUser,
      subsystem: 'FileStorage',
    });
    LogStatus(`[ResolveAccountStorageConfig] Decrypted credential "${credentialEntity.Name}" for account "${accountEntity.Name}"`);
    return { Source: 'Credential', Values: { ...resolved.values } };
  }

  const configJson = providerEntity.Configuration;
  if (configJson) {
    return { Source: 'ProviderConfiguration', Values: JSON.parse(configJson) as Record<string, unknown> };
  }
  return { Source: 'None', Values: {} };
}

/**
 * Initializes a storage driver using account-based credentials from the Credential Engine.
 * This is the enterprise model where credentials are stored in the Credential entity
 * and decrypted at runtime.
 *
 * For providers that issue new refresh tokens on each token refresh (like Box.com),
 * this function automatically configures a callback to persist the new tokens back
 * to the Credential entity in the database.
 *
 * @param options - Configuration options including account, provider, and context user
 * @returns A promise resolving to an initialized FileStorageBase driver
 *
 * @example
 * ```typescript
 * const driver = await initializeDriverWithAccountCredentials({
 *   accountEntity,
 *   providerEntity,
 *   contextUser
 * });
 *
 * // Driver is now ready to use
 * const objects = await driver.ListObjects('/');
 * ```
 */
export async function InitializeDriverWithAccountCredentials(options: AccountStorageDriverOptions): Promise<FileStorageBase> {
  const { accountEntity, contextUser } = options;

  // Create the driver instance using the provider's driver key. Resolution failure throws here,
  // naming the key — it is NEVER allowed to yield a hollow base instance that fails later.
  const driver = ResolveStorageDriver(options.providerEntity);

  // Build the base config with account information (required in enterprise model)
  const baseConfig: StorageProviderConfig = {
    accountId: accountEntity.ID,
    accountName: accountEntity.Name,
  };

  const config = await ResolveAccountStorageConfig(options);

  if (config.Source === 'Credential') {
    // The credential's own values, kept as strings so a token refresh can write them back unchanged.
    const credentialValues = config.Values as Record<string, string>;

    // Create a token refresh callback to persist new tokens back to the database
    // This is critical for providers like Box.com that issue new refresh tokens on each refresh
    const onTokenRefresh: TokenRefreshCallback = async (newRefreshToken: string, newAccessToken?: string) => {
      try {
        LogStatus(`[initializeDriverWithAccountCredentials] Token refresh callback invoked for account "${accountEntity.Name}"`);

        // Get the current credential values and update with new tokens
        const updatedValues: Record<string, string> = { ...credentialValues };
        updatedValues.refreshToken = newRefreshToken;
        if (newAccessToken) {
          updatedValues.accessToken = newAccessToken;
        }

        // Update the credential in the database using the Credential Engine
        await CredentialEngine.Instance.updateCredential(accountEntity.CredentialID, updatedValues, contextUser);

        LogStatus(`[initializeDriverWithAccountCredentials] Successfully persisted new tokens for account "${accountEntity.Name}"`);
      } catch (error) {
        // Log the error but don't throw - the driver still has the tokens in memory
        // and can continue operating. However, the next server restart will fail.
        const errorMessage = error instanceof Error ? error.message : String(error);
        console.error(`[initializeDriverWithAccountCredentials] Failed to persist new tokens for account "${accountEntity.Name}": ${errorMessage}`);
        console.error(`[initializeDriverWithAccountCredentials] WARNING: Authentication may fail after server restart!`);
      }
    };

    // Add the token refresh callback to the config
    baseConfig.onTokenRefresh = onTokenRefresh;

    // Initialize the driver with account info + decrypted credential values + token refresh callback
    await driver.initialize({
      ...baseConfig,
      ...credentialValues,
    });
  } else if (config.Source === 'ProviderConfiguration') {
    // No credential configured - fall back to provider's static configuration
    await driver.initialize({
      ...baseConfig,
      ...config.Values,
    });
    LogStatus(`[initializeDriverWithAccountCredentials] Initialized "${accountEntity.Name}" with provider configuration (no credential)`);
  } else {
    // Initialize with just account info (driver may use env vars or other config)
    await driver.initialize(baseConfig);
    LogStatus(`[initializeDriverWithAccountCredentials] Warning: No credential or configuration for account "${accountEntity.Name}"`);
  }

  return driver;
}

/** @deprecated Use {@link InitializeDriverWithAccountCredentials}. */
export async function initializeDriverWithAccountCredentials(options: AccountStorageDriverOptions): Promise<FileStorageBase> {
  return InitializeDriverWithAccountCredentials(options);
}

/**
 * Extended user context options that can also include account information
 * for the enterprise credential model.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ExtendedUserContextOptions extends UserContextOptions {
  /** Optional account entity for enterprise credential model */
  accountEntity?: MJFileStorageAccountEntity;
}

/**
 * Internal helper to initialize a storage driver with appropriate credentials.
 *
 * Supports two modes:
 * 1. Enterprise model (preferred): When accountEntity is provided in userContext,
 *    uses the Credential Engine to decrypt credentials from the account's CredentialID.
 * 2. Legacy model: Uses provider configuration or throws for OAuth providers.
 *
 * @param providerEntity - The file storage provider entity
 * @param userContext - Optional user context, may include accountEntity for enterprise model
 * @returns An initialized FileStorageBase driver
 */
async function initializeDriver(providerEntity: MJFileStorageProviderEntity, userContext?: ExtendedUserContextOptions): Promise<FileStorageBase> {
  // Enterprise model: Use account-based credentials if accountEntity is provided
  if (userContext?.accountEntity) {
    return InitializeDriverWithAccountCredentials({
      accountEntity: userContext.accountEntity,
      providerEntity,
      contextUser: userContext.contextUser,
    });
  }

  // Legacy model: Use the deprecated user credentials approach
  if (userContext) {
    return initializeDriverWithUserCredentials({
      providerEntity,
      userID: userContext.userID,
      contextUser: userContext.contextUser,
    });
  }

  // No user context - use admin/legacy initialization
  const driver = ResolveStorageDriver(providerEntity);

  // Check if this provider requires OAuth but no user context was provided
  if (providerEntity.RequiresOAuth) {
    throw new Error(`Provider "${providerEntity.Name}" requires OAuth authentication. ` + `Please provide userContext parameter with userID and contextUser.`);
  }

  // Initialize with admin configuration
  const configJson = providerEntity.Get('Configuration') as string | null;
  if (configJson) {
    const config = JSON.parse(configJson);
    await driver.initialize(config);
  }

  return driver;
}

/**
 * Creates a pre-authenticated upload URL for a file in the specified file storage provider.
 *
 * This utility function simplifies the process of creating upload URLs by handling common
 * tasks such as:
 * - Setting the content type based on the file extension if not provided
 * - Setting the file status to 'Uploading'
 * - Managing the provider key if returned by the storage provider
 *
 * The function returns both the updated input object (with additional metadata) and the
 * pre-authenticated upload URL that can be used by clients to upload the file directly
 * to the storage provider.
 *
 * @param providerEntity - The file storage provider entity containing connection details
 * @param input - The input object containing the file details:
 *               - ID: A unique identifier for the file
 *               - Name: The filename to use for storage
 *               - ProviderID: The ID of the storage provider to use
 *               - ContentType: (Optional) The MIME type of the file
 *               - ProviderKey: (Optional) Provider-specific key for the file
 * @param userContext - Optional user context for OAuth providers (required if provider.RequiresOAuth is true)
 * @returns A promise that resolves to an object containing:
 *         - updatedInput: The input object with additional metadata (Status, ContentType, and possibly ProviderKey)
 *         - UploadUrl: The pre-authenticated URL for uploading the file
 *
 * @example
 * ```typescript
 * // Create a pre-authenticated upload URL for a PDF document
 * const fileStorageProvider = await entityMgr.FindById('FileStorageProvider', 'azure-main');
 * const result = await createUploadUrl(
 *   fileStorageProvider,
 *   {
 *     ID: '123',
 *     Name: 'report.pdf',
 *     ProviderID: fileStorageProvider.ID
 *   },
 *   { userID: currentUser.ID, contextUser } // Required for OAuth providers
 * );
 *
 * // The content type is automatically determined from the file extension
 * console.log(result.updatedInput.ContentType); // 'application/pdf'
 *
 * // The status is set to 'Uploading'
 * console.log(result.updatedInput.Status); // 'Uploading'
 *
 * // The upload URL can be sent to the client for direct upload
 * console.log(result.UploadUrl);
 * ```
 */
export const CreateUploadUrl = async <TInput extends { ID: string; Name: string; ProviderID: string; ContentType?: string; ProviderKey?: string }>(
  providerEntity: MJFileStorageProviderEntity,
  input: TInput,
  userContext?: UserContextOptions,
): Promise<{
  updatedInput: TInput & { Status: string; ContentType: string };
  UploadUrl: string;
}> => {
  const { Name, ProviderID } = input;

  const ContentType = input.ContentType ?? mime.lookup(input.Name) ?? 'application/octet-stream';
  const Status = 'Uploading';

  await providerEntity.Load(ProviderID);

  // Initialize driver with user credentials if available, otherwise use admin config
  const driver = await initializeDriver(providerEntity, userContext);

  const { UploadUrl, ...maybeProviderKey } = await driver.CreatePreAuthUploadUrl(Name);
  const updatedInput = { ...input, ...maybeProviderKey, ContentType, Status };

  return { updatedInput, UploadUrl };
};

/** @deprecated Use {@link CreateUploadUrl}. */
export const createUploadUrl = CreateUploadUrl;

/**
 * Creates a pre-authenticated download URL for a file from the specified file storage provider.
 *
 * This utility function simplifies the process of generating download URLs by instantiating
 * the appropriate storage provider driver and delegating to its CreatePreAuthDownloadUrl method.
 * The returned URL can be provided directly to clients for downloading the file without
 * requiring additional authentication.
 *
 * @param providerEntity - The file storage provider entity containing connection details
 * @param providerKeyOrName - The provider key or name of the file to download
 *                           (use the ProviderKey if it was returned during upload, otherwise use the file Name)
 * @param userContext - Optional user context for OAuth providers (required if provider.RequiresOAuth is true)
 * @returns A promise that resolves to the pre-authenticated download URL as a string
 *
 * @example
 * ```typescript
 * // Get a pre-authenticated download URL for a file
 * const fileStorageProvider = await entityMgr.FindById('FileStorageProvider', 'azure-main');
 *
 * // Using the file name
 * const downloadUrl = await createDownloadUrl(fileStorageProvider, 'reports/annual-report.pdf', userContext);
 *
 * // Or using the provider key if returned during upload
 * const downloadUrl = await createDownloadUrl(fileStorageProvider, file.ProviderKey, userContext);
 *
 * // The download URL can be provided to clients for direct download
 * console.log(downloadUrl);
 * ```
 */
export const CreateDownloadUrl = async (
  providerEntity: MJFileStorageProviderEntity,
  providerKeyOrName: string,
  userContext?: UserContextOptions,
): Promise<string> => {
  const driver = await initializeDriver(providerEntity, userContext);
  return driver.CreatePreAuthDownloadUrl(providerKeyOrName);
};

/** @deprecated Use {@link CreateDownloadUrl}. */
export const createDownloadUrl = CreateDownloadUrl;

/**
 * Moves an object from one location to another within the specified file storage provider.
 *
 * This utility function handles moving files by instantiating the appropriate storage
 * provider driver and delegating to its MoveObject method. It can be used to rename files
 * or move them to different directories within the same storage provider.
 *
 * @param providerEntity - The file storage provider entity containing connection details
 * @param oldProviderKeyOrName - The key or name of the object's current location
 *                              (use the ProviderKey if it was returned during upload, otherwise use the file Name)
 * @param newProviderKeyOrName - The key or name for the object's new location
 * @param userContext - Optional user context for OAuth providers (required if provider.RequiresOAuth is true)
 * @returns A promise that resolves to a boolean indicating whether the move operation was successful
 *
 * @example
 * ```typescript
 * // Move a file from one location to another
 * const fileStorageProvider = await entityMgr.FindById('FileStorageProvider', 'azure-main');
 *
 * // Move a file to a different directory
 * const success = await moveObject(
 *   fileStorageProvider,
 *   'drafts/report.docx',
 *   'published/final-report.docx',
 *   userContext
 * );
 *
 * if (success) {
 *   console.log('File successfully moved');
 * } else {
 *   console.log('Failed to move file');
 * }
 * ```
 */
export const MoveObject = async (
  providerEntity: MJFileStorageProviderEntity,
  oldProviderKeyOrName: string,
  newProviderKeyOrName: string,
  userContext?: UserContextOptions,
): Promise<boolean> => {
  const driver = await initializeDriver(providerEntity, userContext);
  return driver.MoveObject(oldProviderKeyOrName, newProviderKeyOrName);
};

/** @deprecated Use {@link MoveObject}. */
export const moveObject = MoveObject;

/**
 * Copies an object from one location to another within the specified file storage provider.
 *
 * This utility function handles copying files by instantiating the appropriate storage
 * provider driver and delegating to its CopyObject method. It can be used to duplicate files
 * within the same storage provider, either in the same folder with a different name or to
 * a different folder.
 *
 * @param providerEntity - The file storage provider entity containing connection details
 * @param sourceProviderKeyOrName - The key or name of the source file to copy
 * @param destinationProviderKeyOrName - The key or name for the destination copy
 * @param userContext - Optional user context for OAuth providers (required if provider.RequiresOAuth is true)
 * @returns A promise that resolves to a boolean indicating whether the copy was successful
 *
 * @example
 * ```typescript
 * const success = await copyObject(
 *   providerEntity,
 *   'documents/report.pdf',
 *   'documents/archive/report-2024.pdf',
 *   userContext
 * );
 *
 * if (success) {
 *   console.log('File successfully copied');
 * } else {
 *   console.log('Failed to copy file');
 * }
 * ```
 */
export const CopyObject = async (
  providerEntity: MJFileStorageProviderEntity,
  sourceProviderKeyOrName: string,
  destinationProviderKeyOrName: string,
  userContext?: UserContextOptions,
): Promise<boolean> => {
  const driver = await initializeDriver(providerEntity, userContext);
  return driver.CopyObject(sourceProviderKeyOrName, destinationProviderKeyOrName);
};

/** @deprecated Use {@link CopyObject}. */
export const copyObject = CopyObject;

/**
 * Deletes a file from the specified file storage provider.
 *
 * This utility function handles file deletion by instantiating the appropriate storage
 * provider driver and delegating to its DeleteObject method. It provides a simple way
 * to remove files that are no longer needed.
 *
 * @param providerEntity - The file storage provider entity containing connection details
 * @param providerKeyOrName - The key or name of the file to delete
 *                           (use the ProviderKey if it was returned during upload, otherwise use the file Name)
 * @param userContext - Optional user context for OAuth providers (required if provider.RequiresOAuth is true)
 * @returns A promise that resolves to a boolean indicating whether the deletion was successful
 *
 * @example
 * ```typescript
 * // Delete a file from storage
 * const fileStorageProvider = await entityMgr.FindById('FileStorageProvider', 'azure-main');
 *
 * // Delete using the file name
 * const deleted = await deleteObject(fileStorageProvider, 'temp/obsolete-document.pdf', userContext);
 *
 * // Or using the provider key if returned during upload
 * const deleted = await deleteObject(fileStorageProvider, file.ProviderKey, userContext);
 *
 * if (deleted) {
 *   console.log('File successfully deleted');
 * } else {
 *   console.log('Failed to delete file - it may not exist or there was an error');
 * }
 * ```
 */
export const DeleteObject = async (
  providerEntity: MJFileStorageProviderEntity,
  providerKeyOrName: string,
  userContext?: UserContextOptions,
): Promise<boolean> => {
  console.log('[deleteObject] Called with:', {
    providerName: providerEntity.Name,
    providerID: providerEntity.ID,
    serverDriverKey: providerEntity.ServerDriverKey,
    providerKeyOrName,
  });

  const driver = await initializeDriver(providerEntity, userContext);

  console.log('[deleteObject] Driver initialized:', {
    driverType: driver.constructor.name,
    hasDeleteMethod: typeof driver.DeleteObject === 'function',
  });

  console.log('[deleteObject] Calling driver.DeleteObject...');
  const result = await driver.DeleteObject(providerKeyOrName);
  console.log('[deleteObject] Result:', result);

  return result;
};

/** @deprecated Use {@link DeleteObject}. */
export const deleteObject = DeleteObject;

/**
 * Lists objects (files) and prefixes (directories) in a storage provider at the specified path.
 *
 * This utility function provides access to the storage provider's file and folder listing
 * functionality. It returns both files and directories found at the specified path prefix,
 * allowing for hierarchical navigation through the storage provider's contents.
 *
 * @param providerEntity - The file storage provider entity containing connection details
 * @param prefix - The path prefix to list objects from (e.g., "/" for root, "documents/" for a specific folder)
 * @param delimiter - The character used to group keys into a hierarchy (defaults to "/")
 * @param userContext - Optional user context for OAuth providers (required if provider.RequiresOAuth is true)
 * @returns A promise that resolves to a StorageListResult containing:
 *          - objects: Array of file metadata (name, size, contentType, lastModified, etc.)
 *          - prefixes: Array of directory/folder path strings
 *
 * @example
 * ```typescript
 * // List contents of the root directory
 * const fileStorageProvider = await entityMgr.FindById('FileStorageProvider', 'aws-s3-main');
 * const result = await listObjects(fileStorageProvider, '/', '/', userContext);
 *
 * // Display files
 * for (const file of result.objects) {
 *   console.log(`File: ${file.name} (${file.size} bytes)`);
 * }
 *
 * // Display folders
 * for (const folder of result.prefixes) {
 *   console.log(`Folder: ${folder}`);
 * }
 *
 * // List contents of a specific folder
 * const docsResult = await listObjects(fileStorageProvider, 'documents/', '/', userContext);
 * ```
 */
export const ListObjects = async (
  providerEntity: MJFileStorageProviderEntity,
  prefix: string,
  delimiter: string = '/',
  userContext?: UserContextOptions,
): Promise<import('./generic/FileStorageBase').StorageListResult> => {
  console.log('[listObjects] Starting with:', {
    providerName: providerEntity.Name,
    serverDriverKey: providerEntity.ServerDriverKey,
    prefix,
    delimiter,
    hasUserContext: !!userContext,
  });

  const driver = await initializeDriver(providerEntity, userContext);

  console.log('[listObjects] Driver initialized:', {
    driverType: driver.constructor.name,
    isConfigured: driver.IsConfigured,
  });

  const result = await driver.ListObjects(prefix, delimiter);
  console.log('[listObjects] Result:', {
    objectsCount: result.objects.length,
    prefixesCount: result.prefixes.length,
  });

  return result;
};

/** @deprecated Use {@link ListObjects}. */
export const listObjects = ListObjects;

/**
 * Result of a cross-provider copy operation
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface CopyBetweenProvidersResult {
  success: boolean;
  message: string;
  bytesTransferred?: number;
  sourceProvider: string;
  destinationProvider: string;
  sourcePath: string;
  destinationPath: string;
}

/**
 * Options for cross-provider copy operations.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface CopyBetweenProvidersOptions {
  /** User context for the source provider (required if source provider.RequiresOAuth is true). Can include accountEntity for enterprise credential model. */
  sourceUserContext?: ExtendedUserContextOptions;
  /** User context for the destination provider (required if destination provider.RequiresOAuth is true). Can include accountEntity for enterprise credential model. */
  destinationUserContext?: ExtendedUserContextOptions;
}

/**
 * Copies a file from one storage provider to another.
 *
 * This utility function enables transferring files between different storage providers
 * (e.g., from Dropbox to Google Drive, or from S3 to Azure). The transfer happens
 * server-side, so the file data flows: Source Provider → Server → Destination Provider.
 *
 * @param sourceProviderEntity - The source file storage provider entity
 * @param destinationProviderEntity - The destination file storage provider entity
 * @param sourcePath - The path to the file in the source provider
 * @param destinationPath - The path where the file should be saved in the destination provider
 * @param options - Optional user context for OAuth providers
 * @returns A promise that resolves to a CopyBetweenProvidersResult
 *
 * @example
 * ```typescript
 * // Copy a file from Dropbox to Google Drive
 * const sourceProvider = await entityMgr.FindById('FileStorageProvider', 'dropbox-id');
 * const destProvider = await entityMgr.FindById('FileStorageProvider', 'gdrive-id');
 *
 * const result = await copyObjectBetweenProviders(
 *   sourceProvider,
 *   destProvider,
 *   'documents/report.pdf',
 *   'imported/report.pdf',
 *   {
 *     sourceUserContext: { userID: currentUser.ID, contextUser },
 *     destinationUserContext: { userID: currentUser.ID, contextUser }
 *   }
 * );
 *
 * if (result.success) {
 *   console.log(`Transferred ${result.bytesTransferred} bytes`);
 * }
 * ```
 */
export const CopyObjectBetweenProviders = async (
  sourceProviderEntity: MJFileStorageProviderEntity,
  destinationProviderEntity: MJFileStorageProviderEntity,
  sourcePath: string,
  destinationPath: string,
  options?: CopyBetweenProvidersOptions,
): Promise<CopyBetweenProvidersResult> => {
  console.log('[copyObjectBetweenProviders] Starting transfer:', {
    sourceProvider: sourceProviderEntity.Name,
    destinationProvider: destinationProviderEntity.Name,
    sourcePath,
    destinationPath,
  });

  const result: CopyBetweenProvidersResult = {
    success: false,
    message: '',
    sourceProvider: sourceProviderEntity.Name,
    destinationProvider: destinationProviderEntity.Name,
    sourcePath,
    destinationPath,
  };

  try {
    // Initialize source driver with user credentials if available
    const sourceDriver = await initializeDriver(sourceProviderEntity, options?.sourceUserContext);

    // Initialize destination driver with user credentials if available
    const destDriver = await initializeDriver(destinationProviderEntity, options?.destinationUserContext);

    console.log('[copyObjectBetweenProviders] Drivers initialized, fetching file from source...');

    // Normalize source path: remove leading/trailing slashes and collapse multiple slashes
    // This ensures consistent path handling across different storage providers
    const normalizedSourcePath = TrimChars(sourcePath, '/').replace(/\/+/g, '/');
    console.log('[copyObjectBetweenProviders] Path normalization:', {
      original: sourcePath,
      normalized: normalizedSourcePath,
    });

    // Get the file from source provider
    const fileData = await sourceDriver.GetObject({ fullPath: normalizedSourcePath });

    if (!fileData || fileData.length === 0) {
      result.message = `Failed to retrieve file from source: ${normalizedSourcePath}`;
      console.error('[copyObjectBetweenProviders]', result.message);
      return result;
    }

    console.log('[copyObjectBetweenProviders] File retrieved, size:', fileData.length, 'bytes');

    // Get metadata for content type
    let contentType = 'application/octet-stream';
    try {
      const metadata = await sourceDriver.GetObjectMetadata({ fullPath: normalizedSourcePath });
      if (metadata.contentType) {
        contentType = metadata.contentType;
      }
    } catch {
      // Use mime-types to guess content type from filename
      const mimeType = mime.lookup(sourcePath);
      if (mimeType) {
        contentType = mimeType;
      }
    }

    console.log('[copyObjectBetweenProviders] Uploading to destination with contentType:', contentType);

    // Upload to destination provider
    const uploadSuccess = await destDriver.PutObject(destinationPath, fileData, contentType);

    if (uploadSuccess) {
      result.success = true;
      result.bytesTransferred = fileData.length;
      result.message = `Successfully copied ${fileData.length} bytes from ${sourceProviderEntity.Name} to ${destinationProviderEntity.Name}`;
      console.log('[copyObjectBetweenProviders]', result.message);
    } else {
      result.message = `Failed to upload file to destination: ${destinationPath}`;
      console.error('[copyObjectBetweenProviders]', result.message);
    }

    return result;
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    result.message = `Transfer failed: ${errorMessage}`;
    console.error('[copyObjectBetweenProviders] Error:', error);
    return result;
  }
};

/** @deprecated Use {@link CopyObjectBetweenProviders}. */
export const copyObjectBetweenProviders = CopyObjectBetweenProviders;

/**
 * Result from a single provider's search attempt
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ProviderSearchResult {
  /** Provider ID */
  providerID: string;
  /** Provider name for display */
  providerName: string;
  /** Whether this provider's search succeeded */
  success: boolean;
  /** Error message if search failed or provider doesn't support search */
  errorMessage?: string;
  /** Search results (empty array if failed) */
  results: FileSearchResult[];
  /** Total matches from this provider */
  totalMatches?: number;
  /** Whether there are more results available */
  hasMore: boolean;
  /** Pagination token for this provider */
  nextPageToken?: string;
}

/**
 * Aggregated results from searching across multiple providers
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface MultiProviderSearchResult {
  /** Results grouped by provider */
  providerResults: ProviderSearchResult[];
  /** Total results across all providers */
  totalResultsReturned: number;
  /** Number of providers that succeeded */
  successfulProviders: number;
  /** Number of providers that failed */
  failedProviders: number;
}

/**
 * Options for multi-provider search
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface SearchAcrossProvidersOptions {
  /** Maximum results per provider (default: 50) */
  maxResultsPerProvider?: number;
  /** File types to filter by (e.g., ['pdf', 'docx']) */
  fileTypes?: string[];
  /** Whether to search file contents (default: false) */
  searchContent?: boolean;
  /** User context for OAuth providers - maps provider ID to user context */
  providerUserContexts?: Map<string, UserContextOptions>;
}

/**
 * Searches for files across multiple storage providers in parallel.
 *
 * This utility function enables searching for files across multiple storage providers
 * simultaneously. Each provider is queried in parallel using Promise.allSettled,
 * ensuring that failures in one provider don't affect results from others.
 *
 * Providers that don't support search (SupportsSearch = false) will return a result
 * with success=false and an appropriate error message rather than being silently skipped.
 *
 * @param providerEntities - Array of provider entities to search
 * @param query - Search query string
 * @param options - Optional search configuration including user contexts for OAuth providers
 * @returns A promise that resolves to aggregated results grouped by provider
 *
 * @example
 * ```typescript
 * // Search across Google Drive and Dropbox
 * const providers = [googleDriveProvider, dropboxProvider];
 * const userContexts = new Map([
 *   [googleDriveProvider.ID, { userID: currentUser.ID, contextUser }],
 *   [dropboxProvider.ID, { userID: currentUser.ID, contextUser }]
 * ]);
 *
 * const result = await searchAcrossProviders(providers, 'quarterly report', {
 *   maxResultsPerProvider: 25,
 *   fileTypes: ['pdf', 'docx'],
 *   providerUserContexts: userContexts
 * });
 *
 * // Process results by provider
 * for (const providerResult of result.providerResults) {
 *   if (providerResult.success) {
 *     console.log(`${providerResult.providerName}: ${providerResult.results.length} results`);
 *   } else {
 *     console.log(`${providerResult.providerName}: ${providerResult.errorMessage}`);
 *   }
 * }
 * ```
 */
export const SearchAcrossProviders = async (
  providerEntities: MJFileStorageProviderEntity[],
  query: string,
  options?: SearchAcrossProvidersOptions,
): Promise<MultiProviderSearchResult> => {
  console.log('[searchAcrossProviders] Starting search:', {
    providerCount: providerEntities.length,
    providers: providerEntities.map((p) => p.Name),
    query,
    options: { ...options, providerUserContexts: options?.providerUserContexts ? '[Map]' : undefined },
  });

  const maxResults = options?.maxResultsPerProvider ?? 50;
  const searchOptions: FileSearchOptions = {
    maxResults,
    fileTypes: options?.fileTypes,
    searchContent: options?.searchContent ?? false,
  };

  // Create search promises for each provider
  const searchPromises = providerEntities.map(async (providerEntity): Promise<ProviderSearchResult> => {
    const providerResult: ProviderSearchResult = {
      providerID: providerEntity.ID,
      providerName: providerEntity.Name,
      success: false,
      results: [],
      hasMore: false,
    };

    try {
      // Check if provider supports search
      if (!providerEntity.SupportsSearch) {
        providerResult.errorMessage = 'This provider does not support search';
        console.log(`[searchAcrossProviders] ${providerEntity.Name}: Does not support search`);
        return providerResult;
      }

      // Get user context for this provider if available
      const userContext = options?.providerUserContexts?.get(providerEntity.ID);

      // Initialize driver with user credentials if available
      const driver = await initializeDriver(providerEntity, userContext);

      // Execute search
      console.log(`[searchAcrossProviders] ${providerEntity.Name}: Executing search...`);
      const searchResult = await driver.SearchFiles(query, searchOptions);

      providerResult.success = true;
      providerResult.results = searchResult.results;
      providerResult.totalMatches = searchResult.totalMatches;
      providerResult.hasMore = searchResult.hasMore;
      providerResult.nextPageToken = searchResult.nextPageToken;

      console.log(`[searchAcrossProviders] ${providerEntity.Name}: Found ${searchResult.results.length} results`);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      providerResult.errorMessage = errorMessage;
      console.error(`[searchAcrossProviders] ${providerEntity.Name}: Error -`, errorMessage);
    }

    return providerResult;
  });

  // Execute all searches in parallel
  const settledResults = await Promise.allSettled(searchPromises);

  // Aggregate results
  const providerResults: ProviderSearchResult[] = [];
  let totalResultsReturned = 0;
  let successfulProviders = 0;
  let failedProviders = 0;

  for (const settled of settledResults) {
    if (settled.status === 'fulfilled') {
      const result = settled.value;
      providerResults.push(result);

      if (result.success) {
        successfulProviders++;
        totalResultsReturned += result.results.length;
      } else {
        failedProviders++;
      }
    } else {
      // Promise rejected (shouldn't happen with our try/catch, but handle it)
      failedProviders++;
      console.error('[searchAcrossProviders] Promise rejected:', settled.reason);
    }
  }

  const aggregatedResult: MultiProviderSearchResult = {
    providerResults,
    totalResultsReturned,
    successfulProviders,
    failedProviders,
  };

  console.log('[searchAcrossProviders] Search complete:', {
    totalResultsReturned,
    successfulProviders,
    failedProviders,
  });

  return aggregatedResult;
};

/** @deprecated Use {@link SearchAcrossProviders}. */
export const searchAcrossProviders = SearchAcrossProviders;

/**
 * Information needed to search a single account
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface AccountSearchInput {
  /** The file storage account entity */
  accountEntity: MJFileStorageAccountEntity;
  /** The file storage provider entity for this account */
  providerEntity: MJFileStorageProviderEntity;
}

/**
 * Result from a single account's search attempt
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface AccountSearchResult {
  /** Account ID */
  accountID: string;
  /** Account name for display */
  accountName: string;
  /** Provider ID */
  providerID: string;
  /** Provider name for display */
  providerName: string;
  /** Whether this account's search succeeded */
  success: boolean;
  /** Error message if search failed or provider doesn't support search */
  errorMessage?: string;
  /** Search results (empty array if failed) */
  results: FileSearchResult[];
  /** Total matches from this account */
  totalMatches?: number;
  /** Whether there are more results available */
  hasMore: boolean;
  /** Pagination token for this account */
  nextPageToken?: string;
}

/**
 * Aggregated results from searching across multiple accounts
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface MultiAccountSearchResult {
  /** Results grouped by account */
  accountResults: AccountSearchResult[];
  /** Total results across all accounts */
  totalResultsReturned: number;
  /** Number of accounts that succeeded */
  successfulAccounts: number;
  /** Number of accounts that failed */
  failedAccounts: number;
}

/**
 * Options for multi-account search
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface SearchAcrossAccountsOptions {
  /** Maximum results per account (default: 50) */
  maxResultsPerAccount?: number;
  /** File types to filter by (e.g., ['pdf', 'docx']) */
  fileTypes?: string[];
  /** Whether to search file contents (default: false) */
  searchContent?: boolean;
  /** Context user for credential decryption */
  contextUser: UserInfo;
}

/**
 * Searches for files across multiple storage accounts in parallel.
 *
 * This is the enterprise version of search that uses the account-based credential model.
 * Each account is searched independently, allowing multiple accounts from the same
 * provider type to be searched (e.g., two different Dropbox accounts).
 *
 * @param accounts - Array of account/provider pairs to search
 * @param query - Search query string
 * @param options - Search configuration including context user for credentials
 * @returns A promise that resolves to aggregated results grouped by account
 *
 * @example
 * ```typescript
 * const accounts = [
 *   { accountEntity: researchDropbox, providerEntity: dropboxProvider },
 *   { accountEntity: marketingDropbox, providerEntity: dropboxProvider },
 *   { accountEntity: engineeringGDrive, providerEntity: gdriveProvider }
 * ];
 *
 * const result = await searchAcrossAccounts(accounts, 'quarterly report', {
 *   maxResultsPerAccount: 25,
 *   fileTypes: ['pdf', 'docx'],
 *   contextUser: currentUser
 * });
 *
 * for (const accountResult of result.accountResults) {
 *   if (accountResult.success) {
 *     console.log(`${accountResult.accountName}: ${accountResult.results.length} results`);
 *   }
 * }
 * ```
 */
export const SearchAcrossAccounts = async (
  accounts: AccountSearchInput[],
  query: string,
  options: SearchAcrossAccountsOptions,
): Promise<MultiAccountSearchResult> => {
  console.log('[searchAcrossAccounts] Starting search:', {
    accountCount: accounts.length,
    accounts: accounts.map((a) => ({ account: a.accountEntity.Name, provider: a.providerEntity.Name })),
    query,
    maxResultsPerAccount: options.maxResultsPerAccount,
    fileTypes: options.fileTypes,
    searchContent: options.searchContent,
  });

  const maxResults = options.maxResultsPerAccount ?? 50;
  const searchOptions: FileSearchOptions = {
    maxResults,
    fileTypes: options.fileTypes,
    searchContent: options.searchContent ?? false,
  };

  // Create search promises for each account
  const searchPromises = accounts.map(async ({ accountEntity, providerEntity }): Promise<AccountSearchResult> => {
    const accountResult: AccountSearchResult = {
      accountID: accountEntity.ID,
      accountName: accountEntity.Name,
      providerID: providerEntity.ID,
      providerName: providerEntity.Name,
      success: false,
      results: [],
      hasMore: false,
    };

    try {
      // Check if provider supports search
      if (!providerEntity.SupportsSearch) {
        accountResult.errorMessage = 'This provider does not support search';
        console.log(`[searchAcrossAccounts] ${accountEntity.Name}: Provider does not support search`);
        return accountResult;
      }

      // Initialize driver with account-based credentials
      const driver = await InitializeDriverWithAccountCredentials({
        accountEntity,
        providerEntity,
        contextUser: options.contextUser,
      });

      // Execute search
      console.log(`[searchAcrossAccounts] ${accountEntity.Name}: Executing search...`);
      const searchResult = await driver.SearchFiles(query, searchOptions);

      accountResult.success = true;
      accountResult.results = searchResult.results;
      accountResult.totalMatches = searchResult.totalMatches;
      accountResult.hasMore = searchResult.hasMore;
      accountResult.nextPageToken = searchResult.nextPageToken;

      console.log(`[searchAcrossAccounts] ${accountEntity.Name}: Found ${searchResult.results.length} results`);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      accountResult.errorMessage = errorMessage;
      console.error(`[searchAcrossAccounts] ${accountEntity.Name}: Error -`, errorMessage);
    }

    return accountResult;
  });

  // Execute all searches in parallel
  const settledResults = await Promise.allSettled(searchPromises);

  // Aggregate results
  const accountResults: AccountSearchResult[] = [];
  let totalResultsReturned = 0;
  let successfulAccounts = 0;
  let failedAccounts = 0;

  for (const settled of settledResults) {
    if (settled.status === 'fulfilled') {
      const result = settled.value;
      accountResults.push(result);

      if (result.success) {
        successfulAccounts++;
        totalResultsReturned += result.results.length;
      } else {
        failedAccounts++;
      }
    } else {
      // Promise rejected (shouldn't happen with our try/catch, but handle it)
      failedAccounts++;
      console.error('[searchAcrossAccounts] Promise rejected:', settled.reason);
    }
  }

  const aggregatedResult: MultiAccountSearchResult = {
    accountResults,
    totalResultsReturned,
    successfulAccounts,
    failedAccounts,
  };

  console.log('[searchAcrossAccounts] Search complete:', {
    totalResultsReturned,
    successfulAccounts,
    failedAccounts,
  });

  return aggregatedResult;
};

/** @deprecated Use {@link SearchAcrossAccounts}. */
export const searchAcrossAccounts = SearchAcrossAccounts;
