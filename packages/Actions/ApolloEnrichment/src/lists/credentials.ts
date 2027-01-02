/**
 * API-key resolution for the Apollo list and search actions.
 *
 * Two paths, in this order:
 *
 *   1. A `CompanyID` param → that company's active Apollo `MJ: Company Integrations`
 *      row → its `CredentialID` → the `apiKey` inside `MJ: Credentials.Values`.
 *      This is the multi-tenant path: several companies in one instance, each with
 *      its own Apollo workspace and its own key.
 *   2. `APOLLO_API_KEY` from the environment, which is what the enrichment actions
 *      in this package have always used. Single-tenant deployments keep working
 *      without any credential rows.
 *
 * `CompanyIntegration.APIKey` is deliberately NOT read, even though it exists and
 * looks like the obvious place. That column is not a decrypt-on-read field, so a
 * key written through metadata sync comes back as the literal ciphertext string
 * `$ENC$…`. Sending that to Apollo produces a 401 whose message says nothing about
 * encryption, and the failure looks exactly like a wrong key. `MJ: Credentials` is
 * the field that decrypts, so it is the only one used.
 *
 * Every write in this surface needs a MASTER Apollo key. That is not something
 * this code can detect ahead of time — a scoped key authenticates fine and then
 * 403s on the first PATCH — so the client turns that 403 into an explanation, and
 * the message below names the requirement up front.
 */
import {
    EntityPermissionType,
    type IMetadataProvider,
    ImpersonationEntityPolicy,
    IsAnonymousPrincipal,
    IsOwnerOrSystemUser,
    LogError,
    Metadata,
    RunView,
    type UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import type { MJCompanyIntegrationEntityType } from '@memberjunction/core-entities';
import { CredentialEngine } from '@memberjunction/credentials';
import { EscapeSQLString, IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import { ApolloAPIKey } from '../config.js';

/** The integration name looked up on the CompanyIntegration row. */
export const APOLLO_INTEGRATION_NAME = 'Apollo';

/** Credential types strictly permitted when resolving Apollo API keys. */
export const APOLLO_ALLOWED_CREDENTIAL_TYPES: ReadonlyArray<string> = Object.freeze([
    'API Key',
    'API Key with Endpoint',
    'Apollo',
    'Apollo API',
]);

/** The standard failure text when neither resolution path yields a key. */
export const NO_APOLLO_KEY_MESSAGE =
    `No Apollo API key could be resolved. Either link an active '${APOLLO_INTEGRATION_NAME}' ` +
    `MJ: Company Integrations row for the supplied CompanyID to an MJ: Credentials record whose Values ` +
    `contain { "apiKey": "…" }, or set the APOLLO_API_KEY environment variable. ` +
    `List reads and every write require a MASTER Apollo key — scoped keys return 403.`;

/** Where a resolved key came from, so an action can say so in its output. */
export interface ResolvedApolloKey {
    apiKey: string;
    source: 'credential' | 'environment';
    /** The CompanyIntegration row's id when resolved through a company; null otherwise. */
    companyIntegrationID: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Pull the Apollo key out of a credential's `Values` JSON.
 *
 * Several key names are accepted because credential records get authored by hand
 * and the casing varies. A `Values` blob that will not parse throws rather than
 * falling through to the environment — a present-but-broken credential is a
 * configuration error worth surfacing, not a reason to silently use a different
 * workspace's key.
 */
export function ExtractApolloKey(values: string | null | undefined, credentialName: string): string | null {
    if (!values || values.trim().length === 0) return null;
    let parsed: unknown;
    try {
        parsed = JSON.parse(values);
    } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        throw new Error(`Apollo credential '${credentialName}' has a Values payload that is not valid JSON: ${msg}`);
    }
    if (!isRecord(parsed)) {
        throw new Error(`Apollo credential '${credentialName}' Values must be a JSON object containing an apiKey.`);
    }
    for (const key of ['apiKey', 'APIKey', 'api_key', 'ApiKey', 'masterApiKey']) {
        const candidate = parsed[key];
        if (typeof candidate === 'string' && candidate.trim().length > 0) {
            return candidate.trim();
        }
    }
    return null;
}

/** @deprecated Use {@link ExtractApolloKey}. */
export function extractApolloKey(values: string | null | undefined, credentialName: string): string | null {
    return ExtractApolloKey(values, credentialName);
}

/**
 * Resolve the key for this run.
 * - Requires an authenticated, non-anonymous, non-impersonated `contextUser` on ALL paths
 *   (including the `APOLLO_API_KEY` environment fallback).
 * - When `companyID` is explicitly provided, FAILS CLOSED on any missing/unauthorized/unlinked
 *   integration or credential (never silently falling back to `APOLLO_API_KEY`).
 * - Returns `null` only when `companyID` is omitted and `APOLLO_API_KEY` is unset.
 */
export async function ResolveApolloAPIKey(
    companyID: string | null,
    contextUser: UserInfo | undefined,
    provider?: IMetadataProvider,
): Promise<ResolvedApolloKey | null> {
    const authorizedUser = assertAuthenticatedApolloCaller(contextUser);
    if (companyID) {
        return resolveFromCompany(companyID, authorizedUser, provider);
    }
    const env = ApolloAPIKey.trim();
    if (env.length > 0) {
        return { apiKey: env, source: 'environment', companyIntegrationID: null };
    }
    return null;
}

/** @deprecated Use {@link ResolveApolloAPIKey}. */
export async function resolveApolloAPIKey(
    companyID: string | null,
    contextUser: UserInfo | undefined,
    provider?: IMetadataProvider,
): Promise<ResolvedApolloKey | null> {
    return ResolveApolloAPIKey(companyID, contextUser, provider);
}

function isImpersonatedCaller(user: UserInfo | null | undefined): boolean {
    if (!user) {
        return false;
    }
    return Boolean(user.ImpersonationContext) || ImpersonationEntityPolicy.Instance.IsImpersonated(user);
}

function assertAuthenticatedApolloCaller(contextUser: UserInfo | undefined): UserInfo {
    if (!contextUser?.ID?.trim() || IsAnonymousPrincipal(contextUser) || isImpersonatedCaller(contextUser)) {
        throw new Error('Authenticated non-impersonated user context is required to resolve Apollo credentials.');
    }
    return contextUser;
}

function canCallerReadEntity(
    contextUser: UserInfo,
    entityName: string,
    provider?: IMetadataProvider,
): boolean | null {
    const md = provider ?? Metadata.Provider;
    const entityInfo = typeof md?.EntityByName === 'function' ? md.EntityByName(entityName) : undefined;
    if (!entityInfo || typeof entityInfo.CheckPermissions !== 'function') {
        return null;
    }
    return entityInfo.CheckPermissions(contextUser, EntityPermissionType.Read, false);
}

async function resolveCompanyIntegrationQueryContext(
    companyID: string,
    authorizedUser: UserInfo,
    provider?: IMetadataProvider,
): Promise<{ queryUser: UserInfo; elevatedViaCompanyRead: boolean }> {
    const canReadCompanyIntegrations = canCallerReadEntity(authorizedUser, 'MJ: Company Integrations', provider);
    if (canReadCompanyIntegrations !== false) {
        return { queryUser: authorizedUser, elevatedViaCompanyRead: false };
    }

    // F-33 removed direct `MJ: Company Integrations` read from the `UI` role.
    // Allow company-scoped Apollo lookup ONLY when caller holds `Read` permission on `MJ: Companies`
    // and can read the requested `companyID` row under their own context.
    const canReadCompanies = canCallerReadEntity(authorizedUser, 'MJ: Companies', provider);
    if (canReadCompanies !== true) {
        throw new Error("Caller does not have read permission on 'MJ: Company Integrations'.");
    }

    const rv = provider ? RunView.FromMetadataProvider(provider) : new RunView();
    const companyLookup = await rv.RunView<{ ID?: string }>(
        {
            EntityName: 'MJ: Companies',
            ExtraFilter: `ID = '${EscapeSQLString(companyID)}'`,
            Fields: ['ID'],
            MaxRows: 1,
            ResultType: 'simple',
        },
        authorizedUser,
    );
    if (!companyLookup.Success || !companyLookup.Results?.some((r) => UUIDsEqual(r.ID, companyID))) {
        throw new Error(`Caller does not have read permission on 'MJ: Company Integrations' or company '${companyID}'.`);
    }

    const md = provider ?? Metadata.Provider;
    const systemUser = md ? await WellKnownUserSource.Instance.GetSystemUser(md) : null;
    if (!systemUser) {
        throw new Error("Unable to resolve System user context for 'MJ: Company Integrations' lookup.");
    }
    return { queryUser: systemUser, elevatedViaCompanyRead: true };
}

function resolveApolloCredentialTypeName(credential: { CredentialTypeID?: string | null; CredentialType?: string | null }): string | null {
    const types = CredentialEngine.Instance.CredentialTypes;
    if (credential.CredentialTypeID && Array.isArray(types)) {
        const matched = types.find((t) => UUIDsEqual(t.ID, credential.CredentialTypeID));
        if (matched?.Name?.trim()) {
            return matched.Name.trim();
        }
    }
    return credential.CredentialType?.trim() || null;
}

function isAllowedApolloCredentialType(typeName: string): boolean {
    const lower = typeName.trim().toLowerCase();
    return APOLLO_ALLOWED_CREDENTIAL_TYPES.some((allowed) => allowed.toLowerCase() === lower);
}

async function resolveFromCompany(
    companyID: string,
    authorizedUser: UserInfo,
    provider?: IMetadataProvider,
): Promise<ResolvedApolloKey> {
    const trimmedCompanyID = companyID.trim();
    // VALIDATE rather than escape. A UUID check admits nothing that could alter ExtraFilter shape.
    if (!IsValidUUID(trimmedCompanyID)) {
        LogError(`ResolveApolloAPIKey: CompanyID '${companyID}' is not a UUID; refusing to build a filter from it.`);
        throw new Error(`CompanyID '${companyID}' is not a valid UUID.`);
    }

    const { queryUser, elevatedViaCompanyRead } = await resolveCompanyIntegrationQueryContext(
        trimmedCompanyID,
        authorizedUser,
        provider,
    );

    const rv = provider ? RunView.FromMetadataProvider(provider) : new RunView();
    const result = await rv.RunView<MJCompanyIntegrationEntityType>(
        {
            EntityName: 'MJ: Company Integrations',
            // IsActive is nullable, so an unset flag must not exclude the row.
            ExtraFilter: `CompanyID = '${EscapeSQLString(trimmedCompanyID)}' AND Integration = '${EscapeSQLString(APOLLO_INTEGRATION_NAME)}' AND (IsActive IS NULL OR IsActive = 1)`,
            ResultType: 'simple',
        },
        queryUser,
    );
    if (!result.Success) {
        const msg = result.ErrorMessage ?? 'unknown error';
        LogError(`ResolveApolloAPIKey: reading MJ: Company Integrations failed — ${msg}`);
        throw new Error(`Failed to read 'MJ: Company Integrations': ${msg}`);
    }
    const row = result.Results?.[0];
    if (!row) {
        throw new Error(`No active '${APOLLO_INTEGRATION_NAME}' integration found for company '${trimmedCompanyID}'.`);
    }
    if (!UUIDsEqual(row.CompanyID, trimmedCompanyID)) {
        throw new Error(`CompanyIntegration ${row.ID} does not belong to company ${trimmedCompanyID}.`);
    }
    if (!row.CredentialID) {
        const msg =
            `CompanyIntegration ${row.ID} has no CredentialID. ` +
            `The APIKey column is not read — link an MJ: Credentials record instead.`;
        LogError(`ResolveApolloAPIKey: ${msg}`);
        throw new Error(msg);
    }

    const canReadCreds = canCallerReadEntity(authorizedUser, 'MJ: Credentials', provider);
    const callerExplicitlyDeniedCredentials = !IsOwnerOrSystemUser(authorizedUser) && canReadCreds === false;
    const requireCallerAuthorization = !elevatedViaCompanyRead && !callerExplicitlyDeniedCredentials;

    const apiKey = await resolveApolloCredentialKey(
        row.CredentialID,
        authorizedUser,
        elevatedViaCompanyRead ? queryUser : authorizedUser,
        requireCallerAuthorization,
        provider,
    );
    return { apiKey, source: 'credential', companyIntegrationID: row.ID };
}

async function resolveApolloCredentialKey(
    credentialID: string,
    contextUser: UserInfo,
    configUser: UserInfo,
    requireCallerAuthorization: boolean,
    provider?: IMetadataProvider,
): Promise<string> {
    await CredentialEngine.Instance.Config(false, configUser, provider);

    const credential = CredentialEngine.Instance.Credentials.find((c) => UUIDsEqual(c.ID, credentialID));
    if (!credential) {
        const msg = `Apollo credential ${credentialID} could not be loaded.`;
        LogError(`ResolveApolloAPIKey: ${msg}`);
        throw new Error(msg);
    }
    if (credential.IsActive === false) {
        const msg = `Apollo credential '${credential.Name}' is inactive.`;
        LogError(`ResolveApolloAPIKey: ${msg}`);
        throw new Error(msg);
    }
    const typeName = resolveApolloCredentialTypeName(credential);
    if (typeName && !isAllowedApolloCredentialType(typeName)) {
        const msg = `Apollo credential '${credential.Name}' has type '${typeName}', which is not permitted for Apollo.`;
        LogError(`ResolveApolloAPIKey: ${msg}`);
        throw new Error(msg);
    }

    const resolved = await CredentialEngine.Instance.GetCredential<Record<string, string>>(credential.Name, {
        credentialId: credentialID,
        contextUser,
        subsystem: 'Apollo',
        expectedCredentialTypes: APOLLO_ALLOWED_CREDENTIAL_TYPES,
        requireCallerAuthorization,
    });
    const values = resolved.values;
    const ownerUserId = values?.ownerUserId;
    if (typeof ownerUserId === 'string' && ownerUserId.trim().length > 0 && !UUIDsEqual(ownerUserId, contextUser.ID)) {
        throw new Error(`Apollo credential '${credential.Name}' belongs to another user.`);
    }
    const apiKey = ExtractApolloKey(values ? JSON.stringify(values) : null, credential.Name);
    if (!apiKey) {
        const msg = `Apollo credential '${credential.Name}' contains no apiKey value.`;
        LogError(`ResolveApolloAPIKey: ${msg}`);
        throw new Error(msg);
    }
    return apiKey;
}
