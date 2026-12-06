import {
    BaseEntity,
    BaseEntityResult,
    EntityDeleteOptions,
    EntitySaveOptions,
    IEntityDataProvider,
    IMetadataProvider,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    type ConnectedAccountFieldSchema,
    type ConnectedAccountOAuthConfig,
    MJUserConnectedAccountTypeEntity,
    USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME,
    ValidateConnectedAccountEnvPrefix,
    ValidateConnectedAccountOAuthUrl,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { RegisterClass, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';

const VALID_FIELD_NAME_REGEX = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/;
const VALID_FIELD_TYPES = new Set(['text', 'password', 'url', 'email']);

function isMetadataProvider(
    provider: IEntityDataProvider | IMetadataProvider | null | undefined
): provider is IMetadataProvider {
    return Boolean(provider && 'ProviderType' in provider);
}

function isSystemOrOwnerAdmin(user: UserInfo | null | undefined): boolean {
    if (!user) {
        return false;
    }
    const systemUserId = UserCache.Instance.GetSystemUser()?.ID;
    if ((systemUserId && UUIDsEqual(user.ID, systemUserId)) || WellKnownUserSource.Instance.IsSystemUser(user)) {
        return true;
    }
    return user.Type === 'Owner';
}

/**
 * Pure validator for `MJ: User Connected Account Types` writes:
 * - Restricts create/update/delete to `System` or `Owner` administrators (preventing lower-privileged
 *   roles from redirecting OAuth token URLs or hijacking `OrgAppCredentialID`).
 * - Enforces HTTPS-only, non-private/loopback OAuth endpoint URLs (anti-SSRF) and forbids `{accessToken}` in URLs.
 * - Enforces `^OAUTH_[A-Z0-9_]+$` on `OAuthConfigJSON.envPrefix` (preventing arbitrary env-var exfiltration).
 * - Validates `FieldSchemaJSON` structure and field identifiers.
 */
export function ValidateUserConnectedAccountTypeMutation(params: {
    canWrite: boolean;
    authFlow: MJUserConnectedAccountTypeEntity['AuthFlow'];
    oauthConfigJson: string | null | undefined;
    fieldSchemaJson: string | null | undefined;
}): string | null {
    if (!params.canWrite) {
        return 'Only System or Owner administrators may create, modify, or delete MJ: User Connected Account Types.';
    }

    if (params.oauthConfigJson && params.oauthConfigJson.trim().length > 0) {
        const cfg = SafeJSONParse<ConnectedAccountOAuthConfig>(params.oauthConfigJson);
        if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) {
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
        const envErr = ValidateConnectedAccountEnvPrefix(cfg.envPrefix);
        if (envErr) {
            return envErr;
        }
    } else if (params.authFlow === 'OAuth2 PKCE' || params.authFlow === 'OAuth2') {
        return `OAuthConfigJSON is required when AuthFlow is '${params.authFlow}'.`;
    }

    if (params.fieldSchemaJson && params.fieldSchemaJson.trim().length > 0) {
        const schema = SafeJSONParse<ConnectedAccountFieldSchema>(params.fieldSchemaJson);
        if (!schema || typeof schema !== 'object' || Array.isArray(schema) || !Array.isArray(schema.fields) || schema.fields.length === 0) {
            return 'FieldSchemaJSON must be a JSON object with a non-empty fields array.';
        }
        for (const field of schema.fields) {
            if (!field || typeof field.name !== 'string' || !VALID_FIELD_NAME_REGEX.test(field.name)) {
                return `FieldSchemaJSON contains an invalid field name '${String(field?.name ?? '')}'.`;
            }
            if (!VALID_FIELD_TYPES.has(field.type)) {
                return `FieldSchemaJSON field '${field.name}' has unsupported type '${String(field.type)}'.`;
            }
        }
    } else if (params.authFlow === 'API Key' || params.authFlow === 'Personal Access Token') {
        return `FieldSchemaJSON is required when AuthFlow is '${params.authFlow}'.`;
    }

    return null;
}

/**
 * Server-side entity subclass for `MJ: User Connected Account Types`:
 * enforces Owner/System write restriction and validates `OAuthConfigJSON` / `FieldSchemaJSON`
 * against SSRF and arbitrary env-var exfiltration before persisting.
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
        });
        if (refusal) {
            this.recordDenied(refusal, this.IsSaved ? 'update' : 'create');
            return false;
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
