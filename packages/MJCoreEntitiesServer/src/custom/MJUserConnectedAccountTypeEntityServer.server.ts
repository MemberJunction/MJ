import {
    BaseEntity,
    BaseEntityResult,
    EntityDeleteOptions,
    EntitySaveOptions,
    IEntityDataProvider,
    IMetadataProvider,
    RunView,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    type ConnectedAccountFieldSchema,
    type ConnectedAccountOAuthConfig,
    FORBIDDEN_PROTOTYPE_KEYS,
    MJUserConnectedAccountTypeEntity,
    RESERVED_OAUTH_AUTHORIZE_PARAMS,
    USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME,
    ValidateConnectedAccountEnvPrefix,
    ValidateConnectedAccountIconClass,
    ValidateConnectedAccountLogoUrl,
    ValidateConnectedAccountOAuthUrl,
    ValidateConnectedAccountTenantId,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, IsValidUUID, RegisterClass, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';

const VALID_FIELD_NAME_REGEX = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/;
const VALID_EXTRA_PARAM_KEY_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;
const VALID_FIELD_TYPES = new Set(['text', 'password', 'url', 'email']);
/** Field names reserved by the server-side token envelope (never permitted in user-editable FieldSchemaJSON). */
const RESERVED_FIELD_SCHEMA_NAMES = new Set([
    'accessToken',
    'refresh_token',
    'refreshToken',
    'expires_at',
    'expiresAt',
    'expires_in',
    'token_type',
    'tokenType',
    'id_token',
    'scope',
]);
/** Maximum fields permitted in a single `FieldSchemaJSON` definition. */
const MAX_SCHEMA_FIELDS = 30;
/** Maximum character length for schema field display labels and placeholders. */
const MAX_SCHEMA_LABEL_LENGTH = 200;
/** Maximum character length for schema field help text and descriptions. */
const MAX_SCHEMA_HELP_TEXT_LENGTH = 500;
/** Maximum custom authorize query parameters allowed in `OAuthConfigJSON.extraAuthorizeParams`. */
const MAX_EXTRA_AUTHORIZE_PARAMS = 20;
/** Maximum length for any custom authorize query parameter value. */
const MAX_EXTRA_AUTHORIZE_PARAM_VALUE_LENGTH = 512;
/** Maximum number of `availableScopes` entries permitted per account type. */
const MAX_AVAILABLE_SCOPES = 100;
/** Maximum length for a single OAuth scope identifier. */
const MAX_SCOPE_STRING_LENGTH = 255;
/** Maximum length for `tokenResponseRoot` or profile mapping path strings. */
const MAX_MAPPING_PATH_LENGTH = 100;
/** Maximum candidate credential names / mapping paths per property. */
const MAX_CANDIDATE_LIST_LENGTH = 10;

function isMetadataProvider(
    provider: IEntityDataProvider | IMetadataProvider | null | undefined
): provider is IMetadataProvider {
    return Boolean(provider && 'ProviderType' in provider);
}

function isServerSystemUser(user: UserInfo | null | undefined): boolean {
    if (!user) {
        return false;
    }
    const systemUserId = UserCache.Instance.GetSystemUser()?.ID;
    return Boolean(
        (systemUserId && UUIDsEqual(user.ID, systemUserId)) ||
            WellKnownUserSource.Instance.IsSystemUser(user)
    );
}

function isSystemOrOwnerAdmin(user: UserInfo | null | undefined): boolean {
    if (!user) {
        return false;
    }
    if (isServerSystemUser(user)) {
        return true;
    }
    // User.Type is NCHAR(15) on SQL Server and can be space-padded (e.g. 'Owner          ').
    return user.Type?.trim() === 'Owner';
}

function hasForbiddenPrototypeKey(obj: object): boolean {
    for (const key of Object.getOwnPropertyNames(obj)) {
        if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
            return true;
        }
    }
    return false;
}

function hasForbiddenPathSegment(path: string): boolean {
    for (const part of path.split('+')) {
        for (const segment of part.trim().split('.')) {
            if (FORBIDDEN_PROTOTYPE_KEYS.has(segment.trim())) {
                return true;
            }
        }
    }
    return false;
}

function validateAvailableScopesArray(scopes: unknown, contextLabel: string): string | null {
    if (scopes === undefined || scopes === null) {
        return null;
    }
    if (!Array.isArray(scopes) || scopes.length > MAX_AVAILABLE_SCOPES) {
        return `${contextLabel}.availableScopes must be an array with at most ${MAX_AVAILABLE_SCOPES} items.`;
    }
    const seen = new Set<string>();
    for (const entry of scopes) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry) || hasForbiddenPrototypeKey(entry)) {
            return `${contextLabel}.availableScopes contains an invalid entry.`;
        }
        const opt = entry as { scope?: unknown; label?: unknown; description?: unknown };
        if (typeof opt.scope !== 'string') {
            return `${contextLabel}.availableScopes entries require a string scope.`;
        }
        const scope = opt.scope.trim();
        if (
            !scope ||
            scope.length > MAX_SCOPE_STRING_LENGTH ||
            scope === '*' ||
            /[\s,*]/.test(scope) ||
            FORBIDDEN_PROTOTYPE_KEYS.has(scope)
        ) {
            return `${contextLabel}.availableScopes contains an invalid scope value '${scope}'.`;
        }
        if (seen.has(scope.toLowerCase())) {
            return `${contextLabel}.availableScopes contains duplicate scope '${scope}'.`;
        }
        seen.add(scope.toLowerCase());
        if (typeof opt.label !== 'string' || !opt.label.trim() || opt.label.trim().length > MAX_SCHEMA_LABEL_LENGTH) {
            return `${contextLabel}.availableScopes entry '${scope}' requires a valid label.`;
        }
        if (
            opt.description !== undefined &&
            opt.description !== null &&
            (typeof opt.description !== 'string' || opt.description.length > MAX_SCHEMA_HELP_TEXT_LENGTH)
        ) {
            return `${contextLabel}.availableScopes entry '${scope}' has an invalid description.`;
        }
    }
    return null;
}

function validateOAuthConfigJson(rawJson: string): string | null {
    const cfg = SafeJSONParse<ConnectedAccountOAuthConfig>(rawJson);
    if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg) || hasForbiddenPrototypeKey(cfg)) {
        return 'OAuthConfigJSON must be a valid JSON object.';
    }
    const authErr = ValidateConnectedAccountOAuthUrl(cfg.authorizeUrl, 'OAuthConfigJSON.authorizeUrl');
    if (authErr) {
        return authErr;
    }
    const tokenErr = ValidateConnectedAccountOAuthUrl(cfg.tokenUrl, 'OAuthConfigJSON.tokenUrl');
    if (tokenErr) {
        return tokenErr;
    }
    if (cfg.userInfoUrl && cfg.userInfoUrl.trim().length > 0) {
        const infoErr = ValidateConnectedAccountOAuthUrl(cfg.userInfoUrl, 'OAuthConfigJSON.userInfoUrl');
        if (infoErr) {
            return infoErr;
        }
    }
    if (cfg.revokeUrl && cfg.revokeUrl.trim().length > 0) {
        const revokeErr = ValidateConnectedAccountOAuthUrl(cfg.revokeUrl, 'OAuthConfigJSON.revokeUrl');
        if (revokeErr) {
            return revokeErr;
        }
    }
    const envErr = ValidateConnectedAccountEnvPrefix(cfg.envPrefix);
    if (envErr) {
        return envErr;
    }
    if (cfg.defaultTenantId !== undefined && cfg.defaultTenantId !== null && cfg.defaultTenantId.trim() !== '') {
        const tenantErr = ValidateConnectedAccountTenantId(cfg.defaultTenantId);
        if (tenantErr) {
            return `OAuthConfigJSON.defaultTenantId is invalid: ${tenantErr}`;
        }
    }
    if (cfg.tokenAuthMethod !== undefined && cfg.tokenAuthMethod !== 'body' && cfg.tokenAuthMethod !== 'basic') {
        return 'OAuthConfigJSON.tokenAuthMethod must be "body" or "basic".';
    }
    if (cfg.tokenResponseRoot !== undefined && cfg.tokenResponseRoot !== null) {
        if (
            typeof cfg.tokenResponseRoot !== 'string' ||
            cfg.tokenResponseRoot.length > MAX_MAPPING_PATH_LENGTH ||
            hasForbiddenPathSegment(cfg.tokenResponseRoot)
        ) {
            return 'OAuthConfigJSON.tokenResponseRoot contains an invalid path.';
        }
    }
    if (cfg.extraAuthorizeParams !== undefined && cfg.extraAuthorizeParams !== null) {
        if (
            typeof cfg.extraAuthorizeParams !== 'object' ||
            Array.isArray(cfg.extraAuthorizeParams) ||
            hasForbiddenPrototypeKey(cfg.extraAuthorizeParams)
        ) {
            return 'OAuthConfigJSON.extraAuthorizeParams must be a JSON object.';
        }
        const entries = Object.entries(cfg.extraAuthorizeParams);
        if (entries.length > MAX_EXTRA_AUTHORIZE_PARAMS) {
            return `OAuthConfigJSON.extraAuthorizeParams supports at most ${MAX_EXTRA_AUTHORIZE_PARAMS} parameters.`;
        }
        for (const [key, val] of entries) {
            if (
                !VALID_EXTRA_PARAM_KEY_REGEX.test(key) ||
                FORBIDDEN_PROTOTYPE_KEYS.has(key) ||
                RESERVED_OAUTH_AUTHORIZE_PARAMS.has(key.toLowerCase())
            ) {
                return `OAuthConfigJSON.extraAuthorizeParams parameter '${key}' is reserved or invalid.`;
            }
            if (typeof val !== 'string' || val.length > MAX_EXTRA_AUTHORIZE_PARAM_VALUE_LENGTH) {
                return `OAuthConfigJSON.extraAuthorizeParams value for '${key}' must be a bounded string.`;
            }
        }
    }
    if (cfg.credentialNames !== undefined && cfg.credentialNames !== null) {
        if (!Array.isArray(cfg.credentialNames) || cfg.credentialNames.length > MAX_CANDIDATE_LIST_LENGTH) {
            return 'OAuthConfigJSON.credentialNames must be a bounded array.';
        }
        if (cfg.credentialNames.some((n) => typeof n !== 'string' || !n.trim() || n.length > MAX_SCHEMA_LABEL_LENGTH)) {
            return 'OAuthConfigJSON.credentialNames contains an invalid credential name.';
        }
    }
    if (cfg.profileMapping !== undefined && cfg.profileMapping !== null) {
        if (typeof cfg.profileMapping !== 'object' || Array.isArray(cfg.profileMapping) || hasForbiddenPrototypeKey(cfg.profileMapping)) {
            return 'OAuthConfigJSON.profileMapping must be a JSON object.';
        }
        for (const list of Object.values(cfg.profileMapping)) {
            if (list === undefined || list === null) {
                continue;
            }
            if (!Array.isArray(list) || list.length > MAX_CANDIDATE_LIST_LENGTH) {
                return 'OAuthConfigJSON.profileMapping arrays must be bounded.';
            }
            if (list.some((p) => typeof p !== 'string' || p.length > MAX_MAPPING_PATH_LENGTH || hasForbiddenPathSegment(p))) {
                return 'OAuthConfigJSON.profileMapping contains an invalid or forbidden path.';
            }
        }
    }
    return validateAvailableScopesArray(cfg.availableScopes, 'OAuthConfigJSON');
}

function validateFieldSchemaJson(rawJson: string): string | null {
    const schema = SafeJSONParse<ConnectedAccountFieldSchema>(rawJson);
    if (
        !schema ||
        typeof schema !== 'object' ||
        Array.isArray(schema) ||
        hasForbiddenPrototypeKey(schema) ||
        !Array.isArray(schema.fields) ||
        schema.fields.length === 0 ||
        schema.fields.length > MAX_SCHEMA_FIELDS
    ) {
        return `FieldSchemaJSON must be a JSON object with 1-${MAX_SCHEMA_FIELDS} fields.`;
    }
    const definedNames = new Set<string>();
    for (const field of schema.fields) {
        if (!field || typeof field !== 'object' || Array.isArray(field) || hasForbiddenPrototypeKey(field)) {
            return 'FieldSchemaJSON contains an invalid field entry.';
        }
        if (
            typeof field.name !== 'string' ||
            !VALID_FIELD_NAME_REGEX.test(field.name) ||
            FORBIDDEN_PROTOTYPE_KEYS.has(field.name) ||
            RESERVED_FIELD_SCHEMA_NAMES.has(field.name)
        ) {
            return `FieldSchemaJSON contains an invalid field name '${String(field?.name ?? '')}'.`;
        }
        if (definedNames.has(field.name)) {
            return `FieldSchemaJSON contains duplicate field name '${field.name}'.`;
        }
        definedNames.add(field.name);
        if (!field.type || !VALID_FIELD_TYPES.has(field.type)) {
            return `FieldSchemaJSON field '${field.name}' has unsupported type '${String(field.type)}'.`;
        }
        if (typeof field.label !== 'string' || !field.label.trim() || field.label.length > MAX_SCHEMA_LABEL_LENGTH) {
            return `FieldSchemaJSON field '${field.name}' requires a valid label (max ${MAX_SCHEMA_LABEL_LENGTH} chars).`;
        }
        if (
            field.placeholder !== undefined &&
            field.placeholder !== null &&
            (typeof field.placeholder !== 'string' || field.placeholder.length > MAX_SCHEMA_LABEL_LENGTH)
        ) {
            return `FieldSchemaJSON field '${field.name}' has an invalid placeholder.`;
        }
        if (
            field.helpText !== undefined &&
            field.helpText !== null &&
            (typeof field.helpText !== 'string' || field.helpText.length > MAX_SCHEMA_HELP_TEXT_LENGTH)
        ) {
            return `FieldSchemaJSON field '${field.name}' has invalid helpText.`;
        }
    }
    if (schema.secretFields !== undefined && schema.secretFields !== null) {
        if (!Array.isArray(schema.secretFields) || schema.secretFields.length > MAX_SCHEMA_FIELDS) {
            return 'FieldSchemaJSON.secretFields must be a bounded array.';
        }
        for (const sf of schema.secretFields) {
            if (typeof sf !== 'string' || !definedNames.has(sf)) {
                return `FieldSchemaJSON.secretFields references unknown field '${String(sf)}'.`;
            }
        }
    }
    return validateAvailableScopesArray(schema.availableScopes, 'FieldSchemaJSON');
}

/**
 * Pure validator for `MJ: User Connected Account Types` writes:
 * - Restricts create/update/delete to `System` or `Owner` administrators (preventing lower-privileged
 *   roles from redirecting OAuth token URLs or hijacking `OrgAppCredentialID`).
 * - Enforces HTTPS-only, non-private/loopback OAuth endpoint & logo URLs (anti-SSRF) and safe Font Awesome icons.
 * - Enforces `^OAUTH_[A-Z0-9_]+$` on `OAuthConfigJSON.envPrefix`, safe `defaultTenantId`, and non-reserved `extraAuthorizeParams`.
 * - Rejects prototype-polluting keys and validates `FieldSchemaJSON` structure and field identifiers.
 */
export function ValidateUserConnectedAccountTypeMutation(params: {
    canWrite: boolean;
    authFlow: MJUserConnectedAccountTypeEntity['AuthFlow'];
    oauthConfigJson: string | null | undefined;
    fieldSchemaJson: string | null | undefined;
    iconClass?: string | null;
    logoUrl?: string | null;
    orgAppCredentialId?: string | null;
}): string | null {
    if (!params.canWrite) {
        return 'Only System or Owner administrators may create, modify, or delete MJ: User Connected Account Types.';
    }

    const iconErr = ValidateConnectedAccountIconClass(params.iconClass);
    if (iconErr) {
        return iconErr;
    }
    const logoErr = ValidateConnectedAccountLogoUrl(params.logoUrl);
    if (logoErr) {
        return logoErr;
    }
    if (params.orgAppCredentialId && !IsValidUUID(params.orgAppCredentialId.trim())) {
        return 'OrgAppCredentialID must be a valid UUID.';
    }

    if (params.oauthConfigJson && params.oauthConfigJson.trim().length > 0) {
        const oauthErr = validateOAuthConfigJson(params.oauthConfigJson);
        if (oauthErr) {
            return oauthErr;
        }
    } else if (params.authFlow === 'OAuth2 PKCE' || params.authFlow === 'OAuth2') {
        return `OAuthConfigJSON is required when AuthFlow is '${params.authFlow}'.`;
    }

    if (params.fieldSchemaJson && params.fieldSchemaJson.trim().length > 0) {
        const schemaErr = validateFieldSchemaJson(params.fieldSchemaJson);
        if (schemaErr) {
            return schemaErr;
        }
    } else if (params.authFlow === 'API Key' || params.authFlow === 'Personal Access Token') {
        return `FieldSchemaJSON is required when AuthFlow is '${params.authFlow}'.`;
    }

    return null;
}

/**
 * Server-side entity subclass for `MJ: User Connected Account Types`:
 * enforces Owner/System write restriction and validates `OAuthConfigJSON`, `FieldSchemaJSON`,
 * `IconClass`, `LogoURL`, and `OrgAppCredentialID` before persisting.
 */
@RegisterClass(BaseEntity, USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME)
export class MJUserConnectedAccountTypeEntityServer extends MJUserConnectedAccountTypeEntity {
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : undefined;
        if (provider?.ProviderType !== 'Database') {
            return super.Save(options);
        }

        const refusal = ValidateUserConnectedAccountTypeMutation({
            canWrite: isSystemOrOwnerAdmin(this.ContextCurrentUser),
            authFlow: this.AuthFlow,
            oauthConfigJson: this.OAuthConfigJSON,
            fieldSchemaJson: this.FieldSchemaJSON,
            iconClass: this.IconClass,
            logoUrl: this.LogoURL,
            orgAppCredentialId: this.OrgAppCredentialID,
        });
        if (refusal) {
            this.recordDenied(refusal, this.IsSaved ? 'update' : 'create');
            return false;
        }

        if (this.OrgAppCredentialID) {
            const exists = await this.verifyOrgAppCredentialExists(provider, this.OrgAppCredentialID);
            if (!exists) {
                this.recordDenied(
                    'The referenced OrgAppCredentialID does not exist or is inaccessible.',
                    this.IsSaved ? 'update' : 'create'
                );
                return false;
            }
        }
        return super.Save(options);
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : undefined;
        if (provider?.ProviderType !== 'Database') {
            return super.Delete(options);
        }
        if (!isSystemOrOwnerAdmin(this.ContextCurrentUser)) {
            this.recordDenied(
                'Only System or Owner administrators may delete MJ: User Connected Account Types.',
                'delete'
            );
            return false;
        }
        return super.Delete(options);
    }

    private async verifyOrgAppCredentialExists(provider: IMetadataProvider, credentialId: string): Promise<boolean> {
        const systemUser =
            (await WellKnownUserSource.Instance.GetSystemUser(provider)) ??
            UserCache.Instance.GetSystemUser() ??
            null;
        const rv = RunView.FromMetadataProvider(provider);
        const actor = this.ContextCurrentUser;
        const authUser = isServerSystemUser(actor) ? (systemUser ?? actor) : (actor ?? systemUser);
        if (!authUser) {
            return false;
        }
        const res = await rv.RunView(
            {
                EntityName: 'MJ: Credentials',
                ExtraFilter: `ID='${EscapeSQLString(credentialId)}'`,
                MaxRows: 1,
                ResultType: 'count_only',
            },
            authUser
        );
        return res.Success && res.TotalRowCount === 1;
    }

    private recordDenied(message: string, type: 'create' | 'update' | 'delete'): void {
        const result = new BaseEntityResult();
        result.Success = false;
        result.Type = type;
        result.Message = message;
        result.StartedAt = new Date();
        result.EndedAt = new Date();
        this.RegisterResultHistoryEntry(result);
    }
}
