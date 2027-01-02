/**
 * API-key resolution for the People Data Labs client, in the same two steps as the Apollo package:
 *
 *   1. A `CompanyID` → that company's active `People Data Labs` `MJ: Company Integrations` row → its
 *      `CredentialID` → the `apiKey` inside `MJ: Credentials.Values`.
 *   2. `PDL_API_KEY` from the environment.
 *
 * `CompanyIntegration.APIKey` is never read: it is not decrypt-on-read, so a synced value comes back
 * as `$ENC$…` ciphertext and a 401 that looks like a wrong key. A credential that exists but is
 * malformed throws rather than falling through to the environment: a present-but-broken credential is
 * a configuration error, not a reason to use a different company's key.
 */
import {
    EntityPermissionType,
    type IMetadataProvider,
    IsAnonymousPrincipal,
    LogError,
    Metadata,
    RunView,
    type UserInfo,
} from '@memberjunction/core';
import type { MJCompanyIntegrationEntityType } from '@memberjunction/core-entities';
import { CredentialEngine } from '@memberjunction/credentials';
import { EscapeSQLString, IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import { PDLAPIKey } from './config.js';

/** The integration name looked up on the CompanyIntegration row. */
export const PDL_INTEGRATION_NAME = 'People Data Labs';

/** Credential types strictly permitted when resolving People Data Labs API keys. */
export const PDL_ALLOWED_CREDENTIAL_TYPES: ReadonlyArray<string> = Object.freeze([
    'API Key',
    'API Key with Endpoint',
    'People Data Labs',
    'People Data Labs API',
]);

/** The standard failure text when neither resolution path yields a key. */
export const NO_PDL_KEY_MESSAGE =
    `No People Data Labs API key could be resolved. Either link an active '${PDL_INTEGRATION_NAME}' ` +
    `MJ: Company Integrations row for the supplied CompanyID to an MJ: Credentials record whose Values ` +
    `contain { "apiKey": "…" }, or set the PDL_API_KEY environment variable.`;

/** Where a resolved key came from, so an action can say so in its output. */
export interface ResolvedPDLKey {
    apiKey: string;
    source: 'credential' | 'environment';
    /** The CompanyIntegration row's id when resolved through a company; null otherwise. */
    companyIntegrationID: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Pull the key out of a credential's `Values` JSON. Several key names are accepted because records are authored by hand. */
export function ExtractPDLKey(values: string | null | undefined, credentialName: string): string | null {
    if (!values || values.trim().length === 0) return null;
    let parsed: unknown;
    try {
        parsed = JSON.parse(values);
    } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        throw new Error(`People Data Labs credential '${credentialName}' has a Values payload that is not valid JSON: ${msg}`);
    }
    if (!isRecord(parsed)) {
        throw new Error(`People Data Labs credential '${credentialName}' Values must be a JSON object containing an apiKey.`);
    }
    for (const key of ['apiKey', 'APIKey', 'api_key', 'ApiKey']) {
        const candidate = parsed[key];
        if (typeof candidate === 'string' && candidate.trim().length > 0) return candidate.trim();
    }
    return null;
}

/**
 * Resolve the key for this run. Returns null when nothing is configured, so an action can answer
 * `CREDENTIALS_NOT_FOUND`; throws when `companyID` resolution fails authorization, credential-type
 * verification, or credential parsing (never falling through to another company's or env key).
 */
export async function ResolvePDLAPIKey(
    companyID: string | null,
    contextUser: UserInfo | undefined,
    provider?: IMetadataProvider,
): Promise<ResolvedPDLKey | null> {
    if (companyID) {
        const fromCredential = await resolveFromCompany(companyID, contextUser, provider);
        if (fromCredential) return fromCredential;
    }
    const env = PDLAPIKey.trim();
    if (env.length > 0) return { apiKey: env, source: 'environment', companyIntegrationID: null };
    return null;
}

function assertAuthorizedCompanyContext(
    contextUser: UserInfo | undefined,
    provider?: IMetadataProvider,
): UserInfo {
    if (!contextUser?.ID?.trim() || IsAnonymousPrincipal(contextUser) || Boolean(contextUser.ImpersonationContext)) {
        throw new Error('Authenticated non-impersonated user context is required to resolve company People Data Labs credentials.');
    }
    const md = provider ?? Metadata.Provider;
    const ciEntity = typeof md?.EntityByName === 'function' ? md.EntityByName('MJ: Company Integrations') : undefined;
    if (ciEntity && typeof ciEntity.CheckPermissions === 'function') {
        if (!ciEntity.CheckPermissions(contextUser, EntityPermissionType.Read, false)) {
            throw new Error("Caller does not have read permission on 'MJ: Company Integrations'.");
        }
    }
    return contextUser;
}

async function resolveFromCompany(
    companyID: string,
    contextUser: UserInfo | undefined,
    provider?: IMetadataProvider,
): Promise<ResolvedPDLKey | null> {
    const authorizedUser = assertAuthorizedCompanyContext(contextUser, provider);
    const trimmedCompanyID = companyID.trim();
    // Validate rather than escape alone: the value goes into an ExtraFilter, and boolean logic such as
    // `x' OR '1'='1` would select another tenant's row. A UUID check admits nothing else.
    if (!IsValidUUID(trimmedCompanyID)) {
        LogError(`ResolvePDLAPIKey: CompanyID '${companyID}' is not a UUID; refusing to build a filter from it.`);
        return null;
    }
    const row = await loadCompanyIntegration(trimmedCompanyID, authorizedUser, provider);
    if (!row) return null;
    if (!UUIDsEqual(row.CompanyID, trimmedCompanyID)) {
        throw new Error(`CompanyIntegration ${row.ID} does not belong to company ${trimmedCompanyID}.`);
    }
    if (!row.CredentialID) {
        LogError(`ResolvePDLAPIKey: CompanyIntegration ${row.ID} has no CredentialID. The APIKey column is not read; link an MJ: Credentials record instead.`);
        return null;
    }
    const apiKey = await resolveCredentialKey(row.CredentialID, authorizedUser, provider);
    return apiKey ? { apiKey, source: 'credential', companyIntegrationID: row.ID } : null;
}

async function loadCompanyIntegration(
    companyID: string,
    contextUser: UserInfo,
    provider?: IMetadataProvider,
): Promise<MJCompanyIntegrationEntityType | null> {
    const rv = provider ? RunView.FromMetadataProvider(provider) : new RunView();
    const result = await rv.RunView<MJCompanyIntegrationEntityType>(
        {
            EntityName: 'MJ: Company Integrations',
            // IsActive is nullable; an unset flag must not exclude the row.
            ExtraFilter: `CompanyID = '${EscapeSQLString(companyID)}' AND Integration = '${EscapeSQLString(PDL_INTEGRATION_NAME)}' AND (IsActive IS NULL OR IsActive = 1)`,
            ResultType: 'simple',
        },
        contextUser,
    );
    if (!result.Success) {
        const msg = result.ErrorMessage ?? 'unknown error';
        LogError(`ResolvePDLAPIKey: reading MJ: Company Integrations failed — ${msg}`);
        throw new Error(`Failed to read 'MJ: Company Integrations': ${msg}`);
    }
    return result.Results?.[0] ?? null;
}

function resolvePDLCredentialTypeName(credential: { CredentialTypeID?: string | null; CredentialType?: string | null }): string | null {
    const types = CredentialEngine.Instance.CredentialTypes;
    if (credential.CredentialTypeID && Array.isArray(types)) {
        const matched = types.find((t) => UUIDsEqual(t.ID, credential.CredentialTypeID));
        if (matched?.Name?.trim()) {
            return matched.Name.trim();
        }
    }
    return credential.CredentialType?.trim() || null;
}

function isAllowedPDLCredentialType(typeName: string): boolean {
    const lower = typeName.trim().toLowerCase();
    return PDL_ALLOWED_CREDENTIAL_TYPES.some((allowed) => allowed.toLowerCase() === lower);
}

/** Through CredentialEngine, which audits the access, enforces RBAC/type/IsActive, stamps LastUsedAt and validates the Values schema. */
async function resolveCredentialKey(
    credentialID: string,
    contextUser: UserInfo,
    provider?: IMetadataProvider,
): Promise<string | null> {
    await CredentialEngine.Instance.Config(false, contextUser, provider);
    const credential = CredentialEngine.Instance.Credentials.find((c) => UUIDsEqual(c.ID, credentialID));
    if (!credential) {
        const msg = `People Data Labs credential ${credentialID} could not be loaded.`;
        LogError(`ResolvePDLAPIKey: ${msg}`);
        throw new Error(msg);
    }
    if (credential.IsActive === false) {
        const msg = `People Data Labs credential '${credential.Name}' is inactive.`;
        LogError(`ResolvePDLAPIKey: ${msg}`);
        throw new Error(msg);
    }
    const typeName = resolvePDLCredentialTypeName(credential);
    if (typeName && !isAllowedPDLCredentialType(typeName)) {
        const msg = `People Data Labs credential '${credential.Name}' has type '${typeName}', which is not permitted for People Data Labs.`;
        LogError(`ResolvePDLAPIKey: ${msg}`);
        throw new Error(msg);
    }

    const resolved = await CredentialEngine.Instance.GetCredential<Record<string, string>>(credential.Name, {
        credentialId: credentialID,
        contextUser,
        subsystem: 'PeopleDataLabs',
        expectedCredentialTypes: PDL_ALLOWED_CREDENTIAL_TYPES,
        requireCallerAuthorization: true,
    });
    const values = resolved.values;
    const ownerUserId = values?.ownerUserId;
    if (typeof ownerUserId === 'string' && ownerUserId.trim().length > 0 && !UUIDsEqual(ownerUserId, contextUser.ID)) {
        throw new Error(`People Data Labs credential '${credential.Name}' belongs to another user.`);
    }
    const apiKey = ExtractPDLKey(values ? JSON.stringify(values) : null, credential.Name);
    if (!apiKey) LogError(`ResolvePDLAPIKey: MJ: Credentials record '${credential.Name}' contains no apiKey value.`);
    return apiKey;
}
