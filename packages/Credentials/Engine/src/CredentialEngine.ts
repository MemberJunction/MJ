import {
    BaseEngine,
    CompositeKey,
    EntityInfo,
    EntityPermissionType,
    IMetadataProvider,
    ImpersonationEntityPolicy,
    IsAnonymousPrincipal,
    IsOwnerOrSystemUser,
    LogError,
    LogStatus,
    Metadata,
    StampRecordAsSystem,
    UserInfo,
    WellKnownUserSource
} from "@memberjunction/core";
import { IsValueEncrypted, UUIDsEqual } from "@memberjunction/global";

import {
    MJAuditLogEntity,
    MJCredentialCategoryEntity,
    MJCredentialEntity,
    MJCredentialTypeEntity
} from "@memberjunction/core-entities";

import Ajv, { ValidateFunction, ErrorObject } from 'ajv';
import addFormats from 'ajv-formats';
import {
    CredentialResolutionOptions,
    ResolvedCredential,
    StoreCredentialOptions,
    UpdateCredentialOptions,
    CredentialValidationResult,
    CredentialAccessDetails,
    UserDelegatedOAuthCredentialValues,
    StoreUserDelegatedCredentialOptions
} from "./types";
import {
    CredentialAccessDeniedError,
    CredentialExpirationConfig,
    CredentialExpirationEvaluation,
    CredentialExpiredError,
    CredentialInactiveError,
    CredentialNotFoundError,
    CredentialOwnerMismatchError,
    CredentialTypeMismatchError,
    CredentialValuesUnreadableError,
    DEFAULT_EXPIRATION_CONFIG,
    EvaluateExpiration
} from "./expiration";




// Hardcoded ID for the "Credential Access" AuditLogType
// This matches the ID in /metadata/audit-log-types/.credential-audit-types.json
const CREDENTIAL_ACCESS_AUDIT_LOG_TYPE_ID = '9375C9F9-1A58-44D6-9B09-8C6AF0714383';

/**
 * CredentialEngine provides secure credential management with:
 * - Automatic caching of credential metadata (types, categories, credentials)
 * - Audit logging of all credential access
 * - Field-level encryption via MemberJunction's EncryptionEngine
 * - Per-request credential override support
 * - Expiration enforcement (see {@link CredentialEngine.ExpirationConfig})
 *
 * All credential access should go through this engine to ensure proper
 * audit logging and consistent credential resolution.
 *
 * Credentials are stored encrypted in the database. The `Values` field contains
 * a JSON blob with credential data (e.g., `{ "apiKey": "sk-..." }`). This field
 * uses MJ field-level encryption - values are encrypted on save and decrypted
 * on load automatically by the entity framework.
 *
 * @example
 * ```typescript
 * // Initialize the engine
 * await CredentialEngine.Instance.Config(false, contextUser);
 *
 * // Get a credential by name
 * const cred = await CredentialEngine.Instance.getCredential('OpenAI', {
 *     contextUser,
 *     subsystem: 'AIService'
 * });
 *
 * // Use the typed credential values
 * openai.setApiKey(cred.values.apiKey);
 * ```
 */
/** Name prefix that marks a per-user delegated OAuth (3LO) credential. */
const USER_DELEGATED_CREDENTIAL_PREFIX = 'UserOAuth3LO:';

export interface CredentialEncryptionDiagnosticResolver {
    ReportUnavailable(encryptedValue: string, credentialID: string): void;
}

export class CredentialEngine extends BaseEngine<CredentialEngine> {
    private encryptionDiagnosticResolver?: CredentialEncryptionDiagnosticResolver;

    public SetEncryptionDiagnosticResolver(resolver: CredentialEncryptionDiagnosticResolver): void {
        this.encryptionDiagnosticResolver = resolver;
    }

    // Cached entity data
    private _credentials: MJCredentialEntity[] = [];
    private _credentialTypes: MJCredentialTypeEntity[] = [];
    private _credentialCategories: MJCredentialCategoryEntity[] = [];

    // Cached entity ID for audit logging
    private _credentialsEntityId: string | null = null;

    // Ajv JSON Schema validator
    private _ajv: Ajv;
    private _schemaValidators: Map<string, ValidateFunction> = new Map();

    // Expiration policy governing how expired credentials are handled
    private _expirationConfig: CredentialExpirationConfig = { ...DEFAULT_EXPIRATION_CONFIG };

    // Credential IDs already warned about this process, so a credential resolved
    // in a hot loop produces one warning rather than one per call. Cleared on refresh.
    private _expiryWarningsIssued: Set<string> = new Set();

    constructor() {
        super();

        // Initialize Ajv with options
        this._ajv = new Ajv({
            allErrors: true,      // Collect all errors, not just first
            strict: false,        // Allow additional properties not in schema
            coerceTypes: false    // Don't auto-convert types
        });

        // Add format validation (uri, email, date, etc.)
        addFormats(this._ajv);
    }

    /**
     * Configures the engine by loading credential metadata from the database.
     * Must be called before using the engine, typically at application startup.
     *
     * @param forceRefresh - If true, reload data even if already loaded
     * @param contextUser - Required on server-side for data access
     * @param provider - Optional metadata provider override
     */
    public async Config(forceRefresh?: boolean, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<void> {
        const params = [
            {
                PropertyName: '_credentials',
                EntityName: 'MJ: Credentials',
                CacheLocal: true
            },
            {
                PropertyName: '_credentialTypes',
                EntityName: 'MJ: Credential Types',
                CacheLocal: true
            },
            {
                PropertyName: '_credentialCategories',
                EntityName: 'MJ: Credential Categories',
                CacheLocal: true
            }
        ];

        // get the entity ID for MJ: Credentials
        let entityMatch: EntityInfo;
        if (provider) {
            entityMatch = provider.Entities.find(e => e.Name?.trim().toLowerCase() === 'mj: credentials')
        }
        else {
            const md = this.ProviderToUse;
            entityMatch = md.EntityByName("MJ: Credentials");
        }
        if (entityMatch) {
            this._credentialsEntityId = entityMatch.ID;
        }
        else {
            throw new Error("Entity not found for MJ: Credentials!")
        }

        // Cached credential rows are about to be replaced, so previously issued
        // warnings no longer describe the data in hand.
        this._expiryWarningsIssued.clear();

        return await this.Load(params, provider, forceRefresh, contextUser);
    }

    /**
     * Returns the singleton instance of the CredentialEngine.
     */
    public static get Instance(): CredentialEngine {
        return super.getInstance<CredentialEngine>();
    }

    // ====================================
    // Cached Data Accessors
    // ====================================

    /**
     * Returns all active credentials loaded from the database.
     */
    /**
     * Shared (application-level) credentials. Per-user delegated OAuth credentials
     * (`UserOAuth3LO:*`) are excluded: their decrypted `Values` belong to one user and are
     * reachable only through {@link GetUserDelegatedCredential} or
     * {@link GetCredential} with that user as `contextUser`, both of which enforce ownership.
     */
    public get Credentials(): MJCredentialEntity[] {
        return this._credentials.filter(c => !this.isUserDelegatedCredential(c));
    }

    /**
     * Returns all credential types loaded from the database.
     */
    public get CredentialTypes(): MJCredentialTypeEntity[] {
        return this._credentialTypes;
    }

    /**
     * Returns all credential categories loaded from the database.
     */
    public get CredentialCategories(): MJCredentialCategoryEntity[] {
        return this._credentialCategories;
    }

    // ====================================
    // Expiration Policy
    // ====================================

    /**
     * The active expiration policy.
     *
     * Defaults to blocking expired credentials with a 30-day warning window and
     * no grace period. Set this once at application startup, before any
     * credential is resolved:
     *
     * ```typescript
     * CredentialEngine.Instance.ExpirationConfig = { policy: 'warn' };
     * ```
     *
     * Assigning a partial object merges it over the current configuration, so
     * callers can change one knob without restating the others.
     */
    public get ExpirationConfig(): CredentialExpirationConfig {
        return { ...this._expirationConfig };
    }

    public set ExpirationConfig(config: Partial<CredentialExpirationConfig>) {
        this._expirationConfig = { ...this._expirationConfig, ...config };
        // A policy change can make previously suppressed warnings relevant again.
        this._expiryWarningsIssued.clear();
    }

    /**
     * Evaluates a credential's expiry against the clock and the active policy.
     *
     * Exposed so consumers that maintain their own credential lists — for
     * example a caller walking a set of fallback bindings — can ask the same
     * question the engine asks, instead of comparing dates by hand and drifting
     * from the engine's warning window and grace period.
     *
     * @param credential - The credential to evaluate.
     * @param policyOverride - Optional per-call policy override.
     */
    public GetExpirationStatus(
        credential: MJCredentialEntity,
        policyOverride?: CredentialExpirationConfig['policy']
    ): CredentialExpirationEvaluation {
        const config = policyOverride
            ? { ...this._expirationConfig, policy: policyOverride }
            : this._expirationConfig;
        return EvaluateExpiration(credential.ExpiresAt, config);
    }

    // ====================================
    // Lookup Methods
    // ====================================

    /**
     * Gets a credential type by name.
     */
    public GetCredentialTypeByName(typeName: string): MJCredentialTypeEntity | undefined {
        return this._credentialTypes.find(t =>
            t.Name.trim().toLowerCase() === typeName.trim().toLowerCase()
        );
    }

    /** @deprecated Use {@link GetCredentialTypeByName}. */
    public getCredentialTypeByName(typeName: string): MJCredentialTypeEntity | undefined {
        return this.GetCredentialTypeByName(typeName);
    }

    /**
     * Gets the default credential for a given type.
     *
     * Expired credentials are excluded, honoring the documented contract of the
     * `ExpiresAt` column that an expired credential is treated as inactive. Use
     * {@link getCredentialById} when you need an expired record regardless.
     */
    public GetDefaultCredentialForType(credentialTypeName: string): MJCredentialEntity | undefined {
        const credType = this.GetCredentialTypeByName(credentialTypeName);
        if (!credType) return undefined;

        return this._credentials.find(c =>
            !this.isUserDelegatedCredential(c) &&
            UUIDsEqual(c.CredentialTypeID, credType.ID) && c.IsDefault && c.IsActive &&
            this.GetExpirationStatus(c).usable
        );
    }

    /** @deprecated Use {@link GetDefaultCredentialForType}. */
    public getDefaultCredentialForType(credentialTypeName: string): MJCredentialEntity | undefined {
        return this.GetDefaultCredentialForType(credentialTypeName);
    }

    /**
     * Gets a credential by ID.
     *
     * Deliberately unfiltered: addressing a credential by its primary key is an
     * exact request, and administration/rotation tooling must be able to load an
     * expired record in order to replace it. Check {@link GetExpirationStatus}
     * if you need to know whether the result is still usable.
     */
    public GetCredentialById(credentialId: string): MJCredentialEntity | undefined {
        const cred = this.findCredentialById(credentialId);
        return cred && !this.isUserDelegatedCredential(cred) ? cred : undefined;
    }

    /** @deprecated Use {@link GetCredentialById}. */
    public getCredentialById(credentialId: string): MJCredentialEntity | undefined {
        return this.GetCredentialById(credentialId);
    }

    /**
     * Gets a credential by type and name.
     *
     * Expired credentials are excluded, for the same reason as
     * {@link getDefaultCredentialForType}.
     */
    public GetCredentialByName(credentialTypeName: string, credentialName: string): MJCredentialEntity | undefined {
        const credType = this.GetCredentialTypeByName(credentialTypeName);
        if (!credType) return undefined;

        return this._credentials.find(c =>
            !this.isUserDelegatedCredential(c) &&
            UUIDsEqual(c.CredentialTypeID, credType.ID) &&
            c.Name.trim().toLowerCase() === credentialName.trim().toLowerCase() &&
            c.IsActive &&
            this.GetExpirationStatus(c).usable
        );
    }

    /** @deprecated Use {@link GetCredentialByName}. */
    public getCredentialByName(credentialTypeName: string, credentialName: string): MJCredentialEntity | undefined {
        return this.GetCredentialByName(credentialTypeName, credentialName);
    }

    // ====================================
    // Main Credential Resolution
    // ====================================

    /**
     * Resolves and returns a credential with decrypted values, logging the access.
     *
     * Resolution order:
     * 1. Direct values from options (per-request override)
     * 2. Specific credential by ID (if credentialId provided)
     * 3. Specific credential by name (if credentialName provided)
     * 4. Default credential for the named credential from database
     *
     * The `Values` field is automatically decrypted by MJ's field-level encryption
     * when the entity is loaded. The decrypted JSON is then parsed and returned
     * as the `values` object.
     *
     * Expiry is enforced here, at resolution time rather than at cache-load
     * time: the engine caches credential rows for the life of the process, so a
     * credential that lapses between two calls must be caught on the second
     * call, not left live until the next refresh.
     *
     * @param credentialName - The name of the credential to resolve (e.g., 'OpenAI', 'SendGrid')
     * @param options - Resolution options including contextUser, overrides, and subsystem
     * @returns Resolved credential with decrypted values
     * @throws {CredentialNotFoundError} if no credential matches the requested name or ID
     * @throws {CredentialExpiredError} if the credential is past its expiry and the active policy blocks it
     */
    public async GetCredential<T extends Record<string, string> = Record<string, string>>(
        credentialName: string,
        options: CredentialResolutionOptions = {}
    ): Promise<ResolvedCredential<T>> {
        const startTime = Date.now();
        let credential: MJCredentialEntity | null = null;
        let values: T = {} as T;
        let source: 'database' | 'request' = 'database';
        // Values supplied by the caller have a lifetime the caller owns, so they
        // are reported valid unless a database record says otherwise.
        let expiration: CredentialExpirationEvaluation = EvaluateExpiration(null);

        try {
            // Ensure engine is loaded
            this.TryThrowIfNotLoaded();

            // 1. Direct values override (highest priority)
            if (options.directValues) {
                values = options.directValues as T;
                source = 'request';
            }
            // 2. Database lookup
            else {
                credential = this.resolveCredential(credentialName, options);
                if (credential) {
                    // Active status is checked centrally BEFORE decrypting/parsing Values so
                    // deactivated credentials cannot be used via by-ID or by-name lookups.
                    if (credential.IsActive === false && options.allowInactive !== true) {
                        throw new CredentialInactiveError(credential.Name, credential.ID);
                    }

                    // Enforce expected credential type(s) before parsing secret Values.
                    this.assertExpectedCredentialType(credential, options);

                    // Enforce caller authorization & delegated-credential ownership before parsing Values.
                    this.assertCallerAuthorized(credential, options);

                    // Expiry is checked before the values are read, so a blocked
                    // credential is never decrypted and never reaches the caller.
                    expiration = this.GetExpirationStatus(credential, options.expirationPolicy);
                    if (!expiration.usable) {
                        throw new CredentialExpiredError(
                            credential.Name,
                            expiration.expiresAt!,
                            credential.ID,
                            Math.abs(expiration.daysUntilExpiration ?? 0)
                        );
                    }
                    this.warnIfExpiringOrExpired(credential, expiration);

                    // Values field is already decrypted by BaseEntity via field-level encryption
                    const parsedValues = this.parseCredentialValues(credential);
                    // Enforce strict OwnerUserID isolation for user-delegated (3LO) or owner-bound credentials
                    this.assertOwnerUserMatch(credential, parsedValues, options.contextUser);
                    values = parsedValues as T;
                    source = 'database';
                } else {
                    throw new CredentialNotFoundError(credentialName);
                }
            }

            // Log successful access
            await this.logAccess(credential, options.contextUser, {
                operation: 'Decrypt',
                subsystem: options.subsystem,
                success: true,
                durationMs: Date.now() - startTime,
                expirationStatus: expiration.status
            });

            // Update LastUsedAt (fire and forget)
            if (credential && options.contextUser) {
                this.updateLastUsedAt(credential.ID, options.contextUser).catch(e => LogError(e));
            }

            return {
                credential,
                values,
                source,
                expiresAt: credential?.ExpiresAt,
                expirationStatus: expiration.status,
                daysUntilExpiration: expiration.daysUntilExpiration
            };

        } catch (error) {
            // Log failed access
            await this.logAccess(credential, options.contextUser, {
                operation: 'Decrypt',
                subsystem: options.subsystem,
                success: false,
                errorMessage: error instanceof CredentialValuesUnreadableError
                    ? (error.StillEncrypted ? 'ENCRYPTION_KEY_UNAVAILABLE' : 'CREDENTIAL_VALUES_UNREADABLE')
                    : error instanceof Error ? error.message : String(error),
                durationMs: Date.now() - startTime,
                expirationStatus: expiration.status
            });
            throw error;
        }
    }

    /** @deprecated Use {@link GetCredential}. */
    public async getCredential<T extends Record<string, string> = Record<string, string>>(
        credentialName: string,
        options: CredentialResolutionOptions = {}
    ): Promise<ResolvedCredential<T>> {
        return this.GetCredential(credentialName, options);
    }

    /**
     * Emits a warning for a credential that is expiring soon, or that was let
     * through while expired under a `'warn'` policy or inside the grace period.
     *
     * Warnings are issued once per credential per process so that a credential
     * resolved inside a hot loop does not flood the log; the set is cleared when
     * the engine refreshes or the policy changes.
     */
    private warnIfExpiringOrExpired(
        credential: MJCredentialEntity,
        expiration: CredentialExpirationEvaluation
    ): void {
        if (expiration.status === 'valid') {
            return;
        }
        if (this._expiryWarningsIssued.has(credential.ID)) {
            return;
        }
        this._expiryWarningsIssued.add(credential.ID);

        const days = expiration.daysUntilExpiration ?? 0;
        if (expiration.status === 'expiring-soon') {
            LogStatus(
                `Credential '${credential.Name}' expires in ${days} day(s) ` +
                `(${expiration.expiresAt?.toISOString()}). Rotate it before it lapses.`
            );
        } else {
            const reason = expiration.withinGrace ? 'inside the configured grace period' : "under a 'warn' expiration policy";
            LogError(
                `Credential '${credential.Name}' EXPIRED ${Math.abs(days)} day(s) ago ` +
                `(${expiration.expiresAt?.toISOString()}) but was used anyway ${reason}. ` +
                `This is not a safe steady state — rotate the credential.`
            );
        }
    }

    /**
     * Stores a new credential with encryption and audit logging.
     *
     * @param credentialTypeName - The type of credential
     * @param name - Name for the credential
     * @param values - The credential values (will be encrypted)
     * @param options - Storage options
     * @param contextUser - Required user context
     * @returns The created credential
     */
    public async StoreCredential(
        credentialTypeName: string,
        name: string,
        values: Record<string, string>,
        options: StoreCredentialOptions,
        contextUser: UserInfo
    ): Promise<MJCredentialEntity> {
        this.TryThrowIfNotLoaded();

        if (this.isImpersonated(contextUser)) {
            throw new CredentialAccessDeniedError(
                name,
                contextUser?.ID ?? null,
                'Impersonation sessions cannot store credentials.'
            );
        }

        const credType = this.GetCredentialTypeByName(credentialTypeName);
        if (!credType) {
            throw new Error(`Credential type not found: ${credentialTypeName}`);
        }

        // Apply default and const values from schema
        const valuesWithDefaults = this.applySchemaDefaults(values, credType.FieldSchema);

        // Validate against FieldSchema using Ajv
        this.validateValues(valuesWithDefaults, credType.FieldSchema, credType.ID);

        // Create credential entity via metadata
        const md = options.provider ?? this.ProviderToUse;
        const credEntity = await md.GetEntityObject<MJCredentialEntity>('MJ: Credentials', contextUser);
        credEntity.NewRecord();
        credEntity.CredentialTypeID = credType.ID;
        credEntity.Name = name;
        credEntity.Description = options.description || null;
        credEntity.Values = JSON.stringify(valuesWithDefaults); // Encryption happens on save
        credEntity.IsDefault = options.isDefault ?? false;
        credEntity.IsActive = true;
        credEntity.CategoryID = options.categoryId || null;
        credEntity.IconClass = options.iconClass || null;
        credEntity.ExpiresAt = options.expiresAt || null;

        const saved = await credEntity.Save();
        if (!saved) {
            throw new Error('Failed to save credential');
        }

        // Log creation
        await this.logAccess(
            credEntity,
            contextUser,
            {
                operation: 'Create',
                success: true
            },
            md
        );

        // With a caller's provider the entity-event subscription updates the cache.
        if (!options.provider) {
            await this.RefreshItem('_credentials');
        }

        return credEntity;
    }

    /** @deprecated Use {@link StoreCredential}. */
    public async storeCredential(
        credentialTypeName: string,
        name: string,
        values: Record<string, string>,
        options: StoreCredentialOptions,
        contextUser: UserInfo
    ): Promise<MJCredentialEntity> {
        return this.StoreCredential(credentialTypeName, name, values, options, contextUser);
    }

    /**
     * Updates credential values with encryption and audit logging.
     *
     * @param credentialId - ID of the credential to update
     * @param values - New credential values
     * @param contextUser - Required user context
     * @param options - Optional provider and new name
     */
    public async UpdateCredential(
        credentialId: string,
        values: Record<string, string>,
        contextUser: UserInfo,
        options?: UpdateCredentialOptions
    ): Promise<void> {
        this.TryThrowIfNotLoaded();

        if (this.isImpersonated(contextUser)) {
            throw new CredentialAccessDeniedError(
                credentialId,
                contextUser?.ID ?? null,
                'Impersonation sessions cannot update credentials.'
            );
        }

        // Serialized against the background timestamp touches (see
        // enqueueCredentialWrite): a fire-and-forget LastUsedAt save that loaded
        // this row before we commit would otherwise rewrite Values from its stale
        // snapshot and silently revert this update.
        await this.enqueueCredentialWrite(credentialId, async () => {
            const md = options?.provider ?? this.ProviderToUse;
            const credEntity = await md.GetEntityObject<MJCredentialEntity>('MJ: Credentials', contextUser);
            const loaded = await credEntity.Load(credentialId);
            if (!loaded) {
                throw new Error(`Credential not found: ${credentialId}`);
            }

            // Get credential type for validation
            const credType = this._credentialTypes.find(t => UUIDsEqual(t.ID, credEntity.CredentialTypeID));
            if (credType) {
                // Apply default and const values from schema
                const valuesWithDefaults = this.applySchemaDefaults(values, credType.FieldSchema);

                // Validate against FieldSchema using Ajv
                this.validateValues(valuesWithDefaults, credType.FieldSchema, credType.ID);

                // Use values with defaults applied
                credEntity.Values = JSON.stringify(valuesWithDefaults); // Encryption happens on save
            } else {
                // No credential type found, just use provided values
                credEntity.Values = JSON.stringify(values);
            }
            if (options?.name) {
                credEntity.Name = options.name;
            }

            const saved = await credEntity.Save();
            if (!saved) {
                throw new Error('Failed to update credential');
            }

            // Log update
            await this.logAccess(credEntity, contextUser, {
                operation: 'Update',
                success: true
            }, md);

            // With a caller's provider the entity-event subscription updates the cache.
            if (!options?.provider) {
                await this.RefreshItem('_credentials');
            }
        });
    }

    /** @deprecated Use {@link UpdateCredential}. */
    public async updateCredential(
        credentialId: string,
        values: Record<string, string>,
        contextUser: UserInfo
    ): Promise<void> {
        return this.UpdateCredential(credentialId, values, contextUser);
    }

    /**
     * Validates credentials against the provider's validation endpoint.
     *
     * @param credentialId - ID of the credential to validate
     * @param contextUser - Required user context
     * @returns Validation result
     */
    public async ValidateCredential(
        credentialId: string,
        contextUser: UserInfo
    ): Promise<CredentialValidationResult> {
        this.TryThrowIfNotLoaded();

        if (!contextUser?.ID?.trim() || IsAnonymousPrincipal(contextUser)) {
            throw new CredentialAccessDeniedError(
                credentialId,
                contextUser?.ID ?? null,
                'Authenticated user context is required.'
            );
        }
        if (this.isImpersonated(contextUser)) {
            throw new CredentialAccessDeniedError(
                credentialId,
                contextUser.ID,
                'Impersonation sessions cannot access credentials.'
            );
        }

        // Enforce RBAC BEFORE looking up the credential so unauthorized callers cannot
        // distinguish non-existent credential IDs from existing ones (no existence oracle).
        if (!IsOwnerOrSystemUser(contextUser) && !this.callerHasCredentialsReadPermission(contextUser)) {
            throw new CredentialAccessDeniedError(
                credentialId,
                contextUser.ID,
                "Caller lacks 'Read' permission on 'MJ: Credentials'."
            );
        }

        const credential = this.findCredentialById(credentialId);
        if (!credential) {
            return {
                isValid: false,
                errors: ['Credential not found'],
                warnings: [],
                validatedAt: new Date()
            };
        }

        // Enforce RBAC, impersonation, and 3LO ownership BEFORE revealing status or parsing Values.
        this.assertCallerAuthorized(credential, {
            contextUser,
            requireCallerAuthorization: true
        });

        // Enforce active and expiration state consistent with GetCredential.
        if (credential.IsActive === false) {
            throw new CredentialInactiveError(credential.Name, credential.ID);
        }
        const expiration = this.GetExpirationStatus(credential);
        if (!expiration.usable) {
            throw new CredentialExpiredError(
                credential.Name,
                expiration.expiresAt!,
                credential.ID,
                Math.abs(expiration.daysUntilExpiration ?? 0)
            );
        }

        const values = this.parseCredentialValues(credential);
        this.assertOwnerUserMatch(credential, values, contextUser);

        // Get credential type for validation endpoint
        const credType = this._credentialTypes.find(t => UUIDsEqual(t.ID, credential.CredentialTypeID));
        if (!credType?.ValidationEndpoint) {
            return {
                isValid: true,
                errors: [],
                warnings: ['No validation endpoint configured'],
                validatedAt: new Date()
            };
        }

        // Call validation endpoint
        const result = await this.callValidationEndpoint(credType.ValidationEndpoint, values);

        // Update LastValidatedAt
        if (contextUser) {
            this.updateLastValidatedAt(credentialId, contextUser).catch(e => LogError(e));
        }

        // Log validation
        await this.logAccess(credential, contextUser, {
            operation: 'Validate',
            success: result.isValid,
            expirationStatus: expiration.status
        });

        return result;
    }

    /** @deprecated Use {@link ValidateCredential}. */
    public async validateCredential(
        credentialId: string,
        contextUser: UserInfo
    ): Promise<CredentialValidationResult> {
        return this.ValidateCredential(credentialId, contextUser);
    }

    // ====================================
    // Per-User Delegated OAuth (3LO) Isolation
    // ====================================

    /**
     * Builds the canonical, isolated credential name for a user-delegated OAuth 2.0 (`3LO`) token.
     */
    public BuildUserDelegatedCredentialName(providerName: string, ownerUserId: string): string {
        return `${USER_DELEGATED_CREDENTIAL_PREFIX}${providerName.trim()}:${ownerUserId.trim().toLowerCase()}`;
    }

    /**
     * Stores or rotates a per-user delegated OAuth 2.0 (`3LO`) credential with strict `ownerUserId`
     * isolation bound inside the encrypted `Values` payload.
     */
    public async StoreUserDelegatedCredential(
        options: StoreUserDelegatedCredentialOptions,
        contextUser: UserInfo
    ): Promise<MJCredentialEntity> {
        this.TryThrowIfNotLoaded();

        const credentialName = this.BuildUserDelegatedCredentialName(options.providerName, options.ownerUserId);
        if (!contextUser?.ID?.trim() || IsAnonymousPrincipal(contextUser)) {
            throw new CredentialAccessDeniedError(
                credentialName,
                contextUser?.ID ?? null,
                'Authenticated non-anonymous user context is required to store user-delegated credentials.'
            );
        }
        if (this.isImpersonated(contextUser)) {
            throw new CredentialAccessDeniedError(
                credentialName,
                contextUser.ID,
                'Impersonation sessions cannot store user-delegated credentials.'
            );
        }
        if (!UUIDsEqual(options.ownerUserId, contextUser.ID)) {
            throw new CredentialOwnerMismatchError(
                credentialName,
                options.ownerUserId,
                contextUser.ID
            );
        }

        const payload = this.buildUserDelegatedPayload(options);

        // One chain per credential name covers the create path too: two first-time stores for the
        // same (provider, user) would otherwise both miss the cache and insert duplicate rows.
        return this.enqueueCredentialWrite(credentialName, async () => {
            const existing = this.findCredentialByExactName(credentialName);
            if (existing) {
                this.assertDelegatedOwner(existing, credentialName, contextUser);
                return this.updateUserDelegatedCredential(existing, payload, options, contextUser);
            }
            return this.createUserDelegatedCredential(credentialName, payload, options, contextUser);
        });
    }

    private buildUserDelegatedPayload(options: StoreUserDelegatedCredentialOptions): UserDelegatedOAuthCredentialValues {
        return {
            ownerUserId: options.ownerUserId,
            principalEmail: options.principalEmail.trim().toLowerCase(),
            providerName: options.providerName.trim(),
            accessToken: options.accessToken,
            refreshToken: options.refreshToken ?? '',
            tokenType: options.tokenType ?? 'Bearer',
            scope: options.scope ?? '',
            tenantId: options.tenantId ?? '',
            issuedAt: new Date().toISOString(),
            expiresAt: options.tokenExpiresAt ?? '',
        };
    }

    /**
     * The stored `ownerUserId` must be present and match the caller before a delegated row is
     * mutated or revoked. Missing or mismatched ownership fails closed rather than allowing overwrite.
     */
    private assertDelegatedOwner(existing: MJCredentialEntity, credentialName: string, contextUser: UserInfo): void {
        const parsed = this.parseCredentialValues(existing);
        const storedOwnerId = typeof parsed.ownerUserId === 'string' ? parsed.ownerUserId.trim() : '';
        if (!storedOwnerId || !UUIDsEqual(storedOwnerId, contextUser.ID)) {
            throw new CredentialOwnerMismatchError(credentialName, storedOwnerId || 'missing', contextUser.ID);
        }
    }

    private async updateUserDelegatedCredential(
        existing: MJCredentialEntity,
        payload: UserDelegatedOAuthCredentialValues,
        options: StoreUserDelegatedCredentialOptions,
        contextUser: UserInfo
    ): Promise<MJCredentialEntity> {
        const md = this.ProviderToUse;
        const credEntity = await md.GetEntityObject<MJCredentialEntity>('MJ: Credentials', contextUser);
        const loaded = await credEntity.Load(existing.ID);
        if (!loaded) {
            throw new Error(`Credential not found: ${existing.ID}`);
        }
        credEntity.Values = JSON.stringify(payload);
        credEntity.IsActive = true;
        credEntity.ExpiresAt = options.expiresAt ?? null;
        const saved = await credEntity.Save();
        if (!saved) {
            throw new Error('Failed to update user-delegated credential');
        }
        await this.logAccess(credEntity, contextUser, {
            operation: 'Update',
            subsystem: 'UserDelegatedOAuth3LO',
            success: true,
        });
        await this.RefreshItem('_credentials');
        return this.findCredentialById(existing.ID) ?? credEntity;
    }

    private async createUserDelegatedCredential(
        credentialName: string,
        payload: UserDelegatedOAuthCredentialValues,
        options: StoreUserDelegatedCredentialOptions,
        contextUser: UserInfo
    ): Promise<MJCredentialEntity> {
        const requestedTypeName = options.credentialTypeName ?? 'OAuth2 Client Credentials';
        const fallbackType = this.GetCredentialTypeByName(requestedTypeName) ?? this._credentialTypes[0];
        if (!fallbackType) {
            throw new Error(`No credential type available to store user-delegated credential for ${options.providerName}`);
        }
        const md = this.ProviderToUse;
        const credEntity = await md.GetEntityObject<MJCredentialEntity>('MJ: Credentials', contextUser);
        credEntity.NewRecord();
        credEntity.CredentialTypeID = fallbackType.ID;
        credEntity.Name = credentialName;
        credEntity.Description = `Per-user 3LO OAuth credential for ${options.principalEmail} on ${options.providerName}`;
        credEntity.Values = JSON.stringify(payload);
        credEntity.IsDefault = false;
        credEntity.IsActive = true;
        credEntity.CategoryID = options.categoryId ?? null;
        credEntity.ExpiresAt = options.expiresAt ?? null;
        const saved = await credEntity.Save();
        if (!saved) {
            throw new Error('Failed to save user-delegated credential');
        }
        await this.logAccess(credEntity, contextUser, {
            operation: 'Create',
            subsystem: 'UserDelegatedOAuth3LO',
            success: true,
        });
        await this.RefreshItem('_credentials');
        return credEntity;
    }

    /**
     * Resolves a user-delegated OAuth 2.0 (`3LO`) credential for `contextUser`, enforcing that
     * `ownerUserId` in the encrypted payload matches `contextUser.ID`.
     */
    public async GetUserDelegatedCredential(
        providerName: string,
        contextUser: UserInfo
    ): Promise<ResolvedCredential<UserDelegatedOAuthCredentialValues> | null> {
        this.TryThrowIfNotLoaded();
        if (!contextUser?.ID?.trim() || IsAnonymousPrincipal(contextUser)) {
            throw new CredentialAccessDeniedError(
                `${USER_DELEGATED_CREDENTIAL_PREFIX}${providerName.trim()}`,
                contextUser?.ID ?? null,
                'Authenticated non-anonymous user context is required to access user-delegated credentials.'
            );
        }
        if (this.isImpersonated(contextUser)) {
            throw new CredentialAccessDeniedError(
                this.BuildUserDelegatedCredentialName(providerName, contextUser.ID),
                contextUser.ID,
                'Impersonation sessions cannot access user-delegated credentials.'
            );
        }
        const credentialName = this.BuildUserDelegatedCredentialName(providerName, contextUser.ID);
        const match = this._credentials.find(
            (c) => c.Name.trim().toLowerCase() === credentialName.toLowerCase() && c.IsActive
        );
        if (!match) {
            return null;
        }
        return this.GetCredential<UserDelegatedOAuthCredentialValues>(credentialName, {
            credentialId: match.ID,
            contextUser,
            subsystem: 'UserDelegatedOAuth3LO',
        });
    }

    /**
     * Deactivates and clears the encrypted token values for a user's delegated OAuth (`3LO`) credential.
     */
    public async RevokeUserDelegatedCredential(
        providerName: string,
        contextUser: UserInfo
    ): Promise<boolean> {
        this.TryThrowIfNotLoaded();
        if (!contextUser?.ID?.trim() || IsAnonymousPrincipal(contextUser)) {
            throw new CredentialAccessDeniedError(
                `${USER_DELEGATED_CREDENTIAL_PREFIX}${providerName.trim()}`,
                contextUser?.ID ?? null,
                'Authenticated non-anonymous user context is required to revoke user-delegated credentials.'
            );
        }
        if (this.isImpersonated(contextUser)) {
            throw new CredentialAccessDeniedError(
                this.BuildUserDelegatedCredentialName(providerName, contextUser.ID),
                contextUser.ID,
                'Impersonation sessions cannot revoke user-delegated credentials.'
            );
        }
        const credentialName = this.BuildUserDelegatedCredentialName(providerName, contextUser.ID);
        const match = this._credentials.find(
            (c) => c.Name.trim().toLowerCase() === credentialName.toLowerCase() && c.IsActive
        );
        if (!match) {
            return false;
        }

        // Verify ownership before revoking (fails closed if ownerUserId is missing or mismatched)
        this.assertDelegatedOwner(match, credentialName, contextUser);

        // Same chain key as StoreUserDelegatedCredential so a store and a revoke for one user never interleave.
        await this.enqueueCredentialWrite(credentialName, async () => {
            const md = this.ProviderToUse;
            const credEntity = await md.GetEntityObject<MJCredentialEntity>('MJ: Credentials', contextUser);
            const loaded = await credEntity.Load(match.ID);
            if (!loaded) return;
            credEntity.IsActive = false;
            credEntity.Values = JSON.stringify({
                ownerUserId: contextUser.ID,
                revokedAt: new Date().toISOString(),
            });
            await credEntity.Save();
            await this.logAccess(credEntity, contextUser, {
                operation: 'Delete',
                subsystem: 'UserDelegatedOAuth3LO',
                success: true,
            });
            await this.RefreshItem('_credentials');
        });
        return true;
    }

    // ====================================
    // Private Helper Methods
    // ====================================

    /**
     * Resolves a credential from the cache based on options.
     *
     * Priority:
     * 1. By ID (if credentialId provided)
     * 2. By name (credentialName parameter)
     * 3. Default for that name
     *
     * Expired credentials are deliberately still matched here. Filtering them
     * out would make an expired credential indistinguishable from a missing one,
     * and "Credential not found: OpenAI" sends an operator hunting for a record
     * that exists and merely needs rotating. The caller — {@link getCredential} —
     * evaluates expiry on the match and raises the specific error instead.
     */
    private resolveCredential(
        credentialName: string,
        options: CredentialResolutionOptions
    ): MJCredentialEntity | null {
        // Try by ID first
        if (options.credentialId) {
            // Internal finder: delegated credentials are resolvable here because GetCredential
            // enforces ownerUserId against options.contextUser before releasing the values.
            return this.findCredentialById(options.credentialId) || null;
        }

        // Try by name (using the main credentialName param or the override).
        // Prefer an active credential when multiple rows share a name; fall back to an
        // inactive match so GetCredential raises CredentialInactiveError (or resolves when allowInactive: true).
        const nameToFind = (options.credentialName || credentialName).trim().toLowerCase();
        const activeCred = this._credentials.find(c =>
            c.Name.trim().toLowerCase() === nameToFind &&
            c.IsActive !== false
        );
        if (activeCred) {
            return activeCred;
        }

        const inactiveCred = this._credentials.find(c =>
            c.Name.trim().toLowerCase() === nameToFind
        );
        if (inactiveCred) {
            return inactiveCred;
        }

        // No match found
        return null;
    }

    /**
     * Validates `options.expectedCredentialType` / `options.expectedCredentialTypes` before
     * any credential values are decrypted or parsed.
     */
    private assertExpectedCredentialType(
        credential: MJCredentialEntity,
        options: CredentialResolutionOptions
    ): void {
        const expected: string[] = [];
        if (options.expectedCredentialType?.trim()) {
            expected.push(options.expectedCredentialType.trim());
        }
        if (options.expectedCredentialTypes?.length) {
            for (const entry of options.expectedCredentialTypes) {
                const trimmed = entry?.trim();
                if (trimmed) {
                    expected.push(trimmed);
                }
            }
        }
        if (expected.length === 0) {
            return;
        }

        const credType = this._credentialTypes.find(t => UUIDsEqual(t.ID, credential.CredentialTypeID));
        const actualTypeName = credType?.Name?.trim() || credential.CredentialType?.trim() || null;
        const actualTypeLower = actualTypeName?.toLowerCase() ?? '';
        const matched = expected.some(entry =>
            UUIDsEqual(credential.CredentialTypeID, entry) ||
            (actualTypeLower.length > 0 && actualTypeLower === entry.toLowerCase())
        );
        if (!matched) {
            throw new CredentialTypeMismatchError(credential.Name, actualTypeName, expected, credential.ID);
        }
    }

    /**
     * True when `contextUser` is operating under an impersonation session, whether stamped on
     * `UserInfo.ImpersonationContext` or tracked via ALS in `ImpersonationEntityPolicy`.
     */
    private isImpersonated(contextUser: UserInfo | null | undefined): boolean {
        if (!contextUser) {
            return false;
        }
        return Boolean(contextUser.ImpersonationContext) || ImpersonationEntityPolicy.Instance.IsImpersonated(contextUser);
    }

    /**
     * Enforces caller authorization before parsing `Values`:
     * - Always validates user-delegated (`UserOAuth3LO:*`) ownership and blocks malformed names,
     *   impersonation (including ALS sessions), and anonymous principals.
     * - Unconditionally rejects impersonated callers (direct or ALS) even when
     *   `options.requireCallerAuthorization` is false.
     * - When `options.requireCallerAuthorization` is true, requires a non-anonymous, non-impersonated
     *   caller who is a System/Owner principal, owns the 3LO credential, or holds `Read` permission
     *   on `MJ: Credentials`.
     */
    private assertCallerAuthorized(
        credential: MJCredentialEntity,
        options: CredentialResolutionOptions
    ): void {
        const contextUser = options.contextUser;
        const isDelegated = this.isUserDelegatedCredential(credential);

        if (isDelegated) {
            const embeddedOwner = this.extractDelegatedOwnerUserId(credential.Name);
            if (!embeddedOwner) {
                throw new CredentialAccessDeniedError(
                    credential.Name,
                    contextUser?.ID ?? null,
                    'Malformed user-delegated credential name; owner cannot be verified.'
                );
            }
            if (!contextUser?.ID?.trim() || IsAnonymousPrincipal(contextUser) || this.isImpersonated(contextUser)) {
                throw new CredentialOwnerMismatchError(
                    credential.Name,
                    embeddedOwner,
                    contextUser?.ID ?? null
                );
            }
            if (!UUIDsEqual(embeddedOwner, contextUser.ID)) {
                throw new CredentialOwnerMismatchError(credential.Name, embeddedOwner, contextUser.ID);
            }
        }

        if (this.isImpersonated(contextUser)) {
            throw new CredentialAccessDeniedError(
                credential.Name,
                contextUser?.ID ?? null,
                'Impersonation sessions cannot access credentials.'
            );
        }

        if (options.requireCallerAuthorization !== true) {
            return;
        }

        if (!contextUser?.ID?.trim() || IsAnonymousPrincipal(contextUser)) {
            throw new CredentialAccessDeniedError(
                credential.Name,
                contextUser?.ID ?? null,
                'Authenticated user context is required.'
            );
        }
        if (isDelegated || IsOwnerOrSystemUser(contextUser) || this.callerHasCredentialsReadPermission(contextUser)) {
            return;
        }

        throw new CredentialAccessDeniedError(
            credential.Name,
            contextUser.ID,
            "Caller lacks 'Read' permission on 'MJ: Credentials'."
        );
    }

    /**
     * Checks whether `contextUser` has `Read` permission on `MJ: Credentials` via the engine's metadata provider.
     * Fails closed (`false`) when metadata or permission evaluation is unavailable.
     */
    private callerHasCredentialsReadPermission(contextUser: UserInfo): boolean {
        const md = this.ProviderToUse;
        const entityInfo = typeof md?.EntityByName === 'function' ? md.EntityByName('MJ: Credentials') : undefined;
        if (!entityInfo || typeof entityInfo.CheckPermissions !== 'function') {
            return false;
        }
        return entityInfo.CheckPermissions(contextUser, EntityPermissionType.Read, false);
    }

    /**
     * Enforces that any credential payload carrying `ownerUserId` (or any `UserOAuth3LO:*`
     * credential) can only be resolved by that exact, non-anonymous, non-impersonated user.
     */
    private assertOwnerUserMatch(
        credential: MJCredentialEntity,
        parsedValues: Record<string, string>,
        contextUser: UserInfo | undefined
    ): void {
        const isDelegated = this.isUserDelegatedCredential(credential);
        const storedOwnerId = typeof parsedValues.ownerUserId === 'string' ? parsedValues.ownerUserId.trim() : '';
        if (!storedOwnerId) {
            if (isDelegated) {
                throw new CredentialOwnerMismatchError(
                    credential.Name,
                    this.extractDelegatedOwnerUserId(credential.Name) ?? 'unknown',
                    contextUser?.ID ?? null
                );
            }
            return;
        }
        const requestingUserId = contextUser?.ID ?? null;
        if (
            !requestingUserId ||
            IsAnonymousPrincipal(contextUser) ||
            this.isImpersonated(contextUser) ||
            !UUIDsEqual(storedOwnerId, requestingUserId)
        ) {
            throw new CredentialOwnerMismatchError(
                credential.Name,
                storedOwnerId,
                requestingUserId
            );
        }
    }

    /**
     * Extracts the trailing owner user ID from a canonical `UserOAuth3LO:<provider>:<ownerUserId>` name.
     */
    private extractDelegatedOwnerUserId(credentialName: string): string | null {
        const trimmed = credentialName.trim();
        if (!trimmed.toLowerCase().startsWith(USER_DELEGATED_CREDENTIAL_PREFIX.toLowerCase())) {
            return null;
        }
        const remainder = trimmed.slice(USER_DELEGATED_CREDENTIAL_PREFIX.length);
        const lastColon = remainder.lastIndexOf(':');
        if (lastColon <= 0) {
            return null;
        }
        const candidate = remainder.slice(lastColon + 1).trim();
        return candidate.length > 0 ? candidate : null;
    }

    /**
     * True for per-user delegated OAuth (3LO) credentials, whose name is built by
     * {@link BuildUserDelegatedCredentialName}.
     */
    private isUserDelegatedCredential(credential: MJCredentialEntity): boolean {
        return credential.Name.trim().toLowerCase().startsWith(USER_DELEGATED_CREDENTIAL_PREFIX.toLowerCase());
    }

    /** Cache lookup by id with no ownership filtering; callers must enforce ownership themselves. */
    private findCredentialById(credentialId: string): MJCredentialEntity | undefined {
        return this._credentials.find(c => UUIDsEqual(c.ID, credentialId));
    }

    private findCredentialByExactName(credentialName: string): MJCredentialEntity | undefined {
        const target = credentialName.trim().toLowerCase();
        return this._credentials.find(c => c.Name.trim().toLowerCase() === target);
    }

    /**
     * Parses a credential's JSON values, handling already-parsed objects.
     *
     * An unreadable field throws rather than reading as `{}`: empty values would let a caller
     * proceed without its secret, skip the `ownerUserId` check, and merge or overwrite the
     * stored values on a later update.
     *
     * @throws CredentialValuesUnreadableError when `Values` is not a JSON object
     */
    private parseCredentialValues(credential: MJCredentialEntity): Record<string, string> {
        const valuesField = credential.Values;
        if (!valuesField) return {};

        // Handle case where it's already an object
        if (typeof valuesField === 'object') {
            return valuesField as Record<string, string>;
        }
        const stillEncrypted = IsValueEncrypted(valuesField);
        let parsed: Record<string, string> | null = null;
        if (stillEncrypted) {
            try {
                this.encryptionDiagnosticResolver?.ReportUnavailable(valuesField, credential.ID);
            } catch {
                // Diagnostic failures must never replace the safe credential error.
            }
        } else {
            try {
                parsed = JSON.parse(valuesField);
            } catch {
                // reported below without the parser's message, which quotes the start of the value
            }
        }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new CredentialValuesUnreadableError(credential.Name, credential.ID, stillEncrypted);
        }
        return parsed;
    }

    /**
     * Gets or compiles a JSON Schema validator for a credential type.
     * Validators are cached for performance.
     */
    private getValidator(credentialTypeId: string, schemaJson: string): ValidateFunction {
        if (!this._schemaValidators.has(credentialTypeId)) {
            const schema = JSON.parse(schemaJson);
            const validator = this._ajv.compile(schema);
            this._schemaValidators.set(credentialTypeId, validator);
        }
        return this._schemaValidators.get(credentialTypeId)!;
    }

    /**
     * Validates credential values against a JSON Schema using Ajv.
     * Supports all JSON Schema Draft 7 constraints including:
     * - required fields
     * - const (fixed values)
     * - enum (allowed values)
     * - format (uri, email, date, etc.)
     * - pattern (regex)
     * - minLength/maxLength
     * - minimum/maximum
     */
    private validateValues(values: Record<string, string>, fieldSchemaJson: string, credentialTypeId?: string): void {
        if (!fieldSchemaJson) return;

        try {
            const validator = credentialTypeId
                ? this.getValidator(credentialTypeId, fieldSchemaJson)
                : this._ajv.compile(JSON.parse(fieldSchemaJson));

            const valid = validator(values);

            if (!valid) {
                const errors = this.formatValidationErrors(validator.errors || []);
                throw new Error(`Credential validation failed:\n${errors.join('\n')}`);
            }
        } catch (e) {
            if (e instanceof SyntaxError) {
                LogError(`Invalid FieldSchema JSON: ${e}`);
                throw new Error('Invalid credential type schema');
            }
            throw e;
        }
    }

    /**
     * Formats Ajv validation errors into user-friendly messages.
     */
    private formatValidationErrors(errors: ErrorObject[]): string[] {
        return errors.map(error => {
            const field = error.instancePath.replace(/^\//, '') || 'credential';

            switch (error.keyword) {
                case 'required':
                    return `Missing required field: ${error.params.missingProperty}`;

                case 'const':
                    return `Field "${field}" must be "${error.params.allowedValue}"`;

                case 'enum':
                    const allowed = error.params.allowedValues.join(', ');
                    return `Field "${field}" must be one of: ${allowed}`;

                case 'format':
                    return `Field "${field}" must be a valid ${error.params.format}`;

                case 'pattern':
                    return `Field "${field}" does not match required pattern`;

                case 'minLength':
                    return `Field "${field}" must be at least ${error.params.limit} characters`;

                case 'maxLength':
                    return `Field "${field}" must be no more than ${error.params.limit} characters`;

                case 'minimum':
                    return `Field "${field}" must be at least ${error.params.limit}`;

                case 'maximum':
                    return `Field "${field}" must be no more than ${error.params.limit}`;

                default:
                    return `Field "${field}": ${error.message}`;
            }
        });
    }

    /**
     * Applies default and const values from JSON Schema to credential values.
     * This ensures fields with default or const constraints are auto-populated.
     */
    private applySchemaDefaults(values: Record<string, string>, fieldSchemaJson: string): Record<string, string> {
        if (!fieldSchemaJson) return values;

        try {
            const schema = JSON.parse(fieldSchemaJson);
            const properties = schema.properties || {};
            const result = { ...values };

            for (const [fieldName, fieldSchema] of Object.entries(properties)) {
                const propSchema = fieldSchema as Record<string, unknown>;

                // Apply const if field is missing (const takes priority)
                if (!(fieldName in result) && 'const' in propSchema) {
                    result[fieldName] = String(propSchema.const);
                }
                // Apply default if field is missing and no const
                else if (!(fieldName in result) && 'default' in propSchema) {
                    result[fieldName] = String(propSchema.default);
                }
            }

            return result;
        } catch (e) {
            LogError(`Failed to apply schema defaults: ${e}`);
            return values;
        }
    }

    /**
     * Per-credential write chains backing {@link enqueueCredentialWrite}. Keyed by
     * normalized credential ID; entries are removed as soon as their chain drains,
     * so the map only holds credentials with a write currently in flight.
     */
    private _credentialWriteChains: Map<string, Promise<void>> = new Map();

    /**
     * Minimum time, in ms, between two `LastUsedAt` (or two `LastValidatedAt`) saves of one
     * credential from this process. 0 saves on every use.
     *
     * Each touch is an entity save, so it costs a database round trip, a Record Change and a cache
     * invalidation. Credentials are read on hot paths (a server resolving an API key per request),
     * so touching on every read multiplies all three. The timestamps are informational; a minute of
     * staleness is the trade, the same one `APIKeyEngine` makes for API keys.
     */
    public TimestampTouchIntervalMs = 60_000;

    /** When this process last started a touch, keyed `credentialId|column` (lower-cased). */
    private _lastTimestampTouchAt: Map<string, number> = new Map();

    /** Set once a missing right to create audit rows is logged; it would otherwise repeat on every read. */
    private _auditRefusalLogged = false;

    /**
     * Serializes writes to a single credential row within this process.
     *
     * Why: each operation loads the row and then saves it, so two that overlap work from the same
     * starting values. Chaining them makes each one load only after the previous one committed.
     * A save normally sends only the columns that changed, so a timestamp touch does not carry
     * `Values` back; with `databaseSettings.deltaUpdates: false` a save sends every column, and
     * this ordering is then what stops a touch from reverting a concurrent updateCredential().
     *
     * Scope, precisely: this serializes the writes that go THROUGH THIS ENGINE —
     * updateCredential and the two timestamp touches. It is not a lock on the row: code that saves
     * the `MJ: Credentials` entity directly, and other server processes, are outside the chain.
     *
     * The returned promise settles with the operation's own outcome; a rejected
     * operation does not break the chain for subsequent writers.
     */
    private enqueueCredentialWrite<T = void>(credentialKey: string, operation: () => Promise<T>): Promise<T> {
        const key = credentialKey.trim().toLowerCase();
        const prev = this._credentialWriteChains.get(key) ?? Promise.resolve();
        const next: Promise<T> = prev.then(operation, operation);
        // The chain link swallows the rejection (it surfaces to this call's
        // caller via `next`) so an un-awaited chain never emits an unhandled
        // rejection, and cleans the map up once it drains.
        const link: Promise<void> = next.then(
            () => undefined,
            () => undefined
        ).finally(() => {
            if (this._credentialWriteChains.get(key) === link) {
                this._credentialWriteChains.delete(key);
            }
        });
        this._credentialWriteChains.set(key, link);
        return next;
    }

    /**
     * Updates the LastUsedAt timestamp on a credential, at most once per
     * {@link TimestampTouchIntervalMs}.
     */
    private async updateLastUsedAt(credentialId: string, contextUser: UserInfo): Promise<void> {
        await this.touchThrottled(credentialId, 'LastUsedAt', contextUser);
    }

    /**
     * Updates the LastValidatedAt timestamp on a credential, at most once per
     * {@link TimestampTouchIntervalMs}.
     */
    private async updateLastValidatedAt(credentialId: string, contextUser: UserInfo): Promise<void> {
        await this.touchThrottled(credentialId, 'LastValidatedAt', contextUser);
    }

    /**
     * Runs a timestamp touch unless this process started one for the same credential and column
     * within {@link TimestampTouchIntervalMs}. The slot is claimed before the save and kept whatever
     * its outcome: a burst of reads schedules one touch, and a save that keeps failing is attempted
     * once per interval rather than on every read (#7920).
     */
    private async touchThrottled(credentialId: string, column: 'LastUsedAt' | 'LastValidatedAt', contextUser: UserInfo): Promise<void> {
        const key = `${credentialId.trim().toLowerCase()}|${column}`;
        const now = Date.now();
        const last = this._lastTimestampTouchAt.get(key);
        if (this.TimestampTouchIntervalMs > 0 && last !== undefined && now - last < this.TimestampTouchIntervalMs) {
            return;
        }
        this._lastTimestampTouchAt.set(key, now);
        await this.enqueueCredentialWrite(credentialId, () =>
            this.touchCredentialTimestamp(credentialId, column, contextUser));
    }

    /**
     * Sets a timestamp column. Saved as the MJ system user: most callers may not update credential
     * rows (the stock `UI` role may not even read them), and the timestamp records that the server
     * used the credential, not an edit the caller makes. {@link StampRecordAsSystem} logs a failure and does not throw.
     */
    private async touchCredentialTimestamp(
        credentialId: string,
        column: 'LastUsedAt' | 'LastValidatedAt',
        contextUser: UserInfo
    ): Promise<void> {
        await StampRecordAsSystem<MJCredentialEntity>({
            EntityName: 'MJ: Credentials',
            Key: CompositeKey.FromID(credentialId),
            Provider: this.ProviderToUse,
            Caller: contextUser,
            Apply: credential => { credential[column] = new Date(); },
        });
    }

    /**
     * Calls a validation endpoint to verify credentials.
     * Override this method for custom validation logic.
     */
    protected async callValidationEndpoint(
        endpoint: string,
        values: Record<string, string>
    ): Promise<CredentialValidationResult> {
        // Default implementation - subclasses can override
        // In a real implementation, this would make an HTTP call to the endpoint
        LogStatus(`Validation endpoint configured but not implemented: ${endpoint}`);
        return {
            isValid: true,
            errors: [],
            warnings: ['Validation endpoint call not implemented'],
            validatedAt: new Date()
        };
    }

    /**
     * Logs credential access to the AuditLog entity. Written as the MJ system user, so the audit
     * trail does not depend on the caller's own right to create audit rows; `UserID` names the caller.
     */
    private async logAccess(
        credential: MJCredentialEntity | null,
        contextUser: UserInfo | undefined,
        details: CredentialAccessDetails,
        provider?: IMetadataProvider
    ): Promise<void> {
        try {
            // Skip logging if no context user (can't create audit log without user)
            if (!contextUser) {
                return;
            }

            const md = provider ?? this.ProviderToUse;
            const writer = await WellKnownUserSource.Instance.GetSystemUserOr(md, contextUser);
            const auditLog = await md.GetEntityObject<MJAuditLogEntity>('MJ: Audit Logs', writer);
            if (!auditLog.CheckPermissions(EntityPermissionType.Create, false)) {
                // Checked first because a refused Save() reports the user's name and email.
                if (!this._auditRefusalLogged) {
                    this._auditRefusalLogged = true;
                    LogError("Failed to log credential access: the writing user may not create 'MJ: Audit Logs' rows. Logged once per process.");
                }
                return;
            }
            auditLog.NewRecord();

            auditLog.UserID = contextUser.ID;
            auditLog.AuditLogTypeID = CREDENTIAL_ACCESS_AUDIT_LOG_TYPE_ID;
            auditLog.Status = details.success ? 'Success' : 'Failed';
            auditLog.Description = credential
                ? `${details.operation} credential '${credential.Name}'`
                : `${details.operation} credential (not found)`;
            auditLog.Details = JSON.stringify({
                operation: details.operation,
                subsystem: details.subsystem,
                errorMessage: details.errorMessage,
                durationMs: details.durationMs,
                expirationStatus: details.expirationStatus
            });

            if (credential && this._credentialsEntityId) {
                auditLog.EntityID = this._credentialsEntityId;
                auditLog.RecordID = credential.ID;
            }

            if (!await auditLog.Save()) {
                LogError(`Failed to log credential access: ${auditLog.LatestResult?.CompleteMessage ?? 'no result message'}`);
            }
        } catch (e) {
            // Non-fatal - don't let audit logging failure break credential access
            LogError(`Failed to log credential access: ${e}`);
        }
    }
}