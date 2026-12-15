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
import { LogError, Metadata, RunView, type UserInfo } from '@memberjunction/core';
import type { MJCompanyIntegrationEntityType, MJCredentialEntity } from '@memberjunction/core-entities';
import { ApolloAPIKey } from '../config.js';
import { CredentialEngine } from '@memberjunction/credentials';

/** The integration name looked up on the CompanyIntegration row. */
export const APOLLO_INTEGRATION_NAME = 'Apollo';

/** The standard failure text when neither resolution path yields a key. */
export const NO_APOLLO_KEY_MESSAGE =
    `No Apollo API key could be resolved. Either link an active '${APOLLO_INTEGRATION_NAME}' ` +
    `MJ: Company Integrations row for the supplied CompanyID to an MJ: Credentials record whose Values ` +
    `contain { "apiKey": "…" }, or set the APOLLO_API_KEY environment variable. ` +
    `List reads and every write require a MASTER Apollo key — scoped keys return 403.`;

/** Where a resolved key came from, so an action can say so in its output. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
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
 * Resolve the key for this run. `companyID` is optional: without it, only the
 * environment is consulted.
 *
 * Returns null rather than throwing when nothing is configured, so an action can
 * answer with `CREDENTIALS_NOT_FOUND` instead of a stack trace. A credential that
 * exists but is malformed does throw — see {@link extractApolloKey}.
 */
export async function ResolveApolloAPIKey(
    companyID: string | null,
    contextUser: UserInfo | undefined,
): Promise<ResolvedApolloKey | null> {
    if (companyID) {
        const fromCredential = await resolveFromCompany(companyID, contextUser);
        if (fromCredential) return fromCredential;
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
): Promise<ResolvedApolloKey | null> {
    return ResolveApolloAPIKey(companyID, contextUser);
}

/** Canonical 8-4-4-4-12 hex form. `CompanyID` is a uniqueidentifier, so anything else is not one. */
const UUID_PATTERN = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

async function resolveFromCompany(companyID: string, contextUser: UserInfo | undefined): Promise<ResolvedApolloKey | null> {
    // VALIDATE rather than escape. This value is interpolated into an ExtraFilter, and while
    // `ValidateUserProvidedSQLClause` blocks `;`, `--`, UNION and DML, it does NOT block boolean
    // logic: `x' OR '1'='1` passes the screen, which is enough to select a DIFFERENT TENANT'S
    // CompanyIntegration row and therefore resolve their Apollo key. A UUID check admits nothing
    // that could alter the clause's shape, which escaping alone does not guarantee.
    if (!UUID_PATTERN.test(companyID)) {
        LogError(`resolveApolloAPIKey: CompanyID '${companyID}' is not a UUID; refusing to build a filter from it.`);
        return null;
    }

    const rv = new RunView();
    const result = await rv.RunView<MJCompanyIntegrationEntityType>(
        {
            EntityName: 'MJ: Company Integrations',
            // IsActive is nullable, so an unset flag must not exclude the row —
            // a company with one Apollo integration and a NULL IsActive is the
            // common shape after a hand-authored insert.
            ExtraFilter: `CompanyID = '${companyID}' AND Integration = '${APOLLO_INTEGRATION_NAME}' AND (IsActive IS NULL OR IsActive = 1)`,
            ResultType: 'simple',
        },
        contextUser,
    );
    if (!result.Success) {
        LogError(`resolveApolloAPIKey: reading MJ: Company Integrations failed — ${result.ErrorMessage ?? 'unknown error'}`);
        return null;
    }
    const row = result.Results?.[0];
    if (!row) return null;
    if (!row.CredentialID) {
        LogError(
            `resolveApolloAPIKey: CompanyIntegration ${row.ID} has no CredentialID. ` +
            `The APIKey column is not read — it is not decrypt-on-read, so a synced value comes back as ciphertext. ` +
            `Link an MJ: Credentials record instead.`,
        );
        return null;
    }

    // Through CredentialEngine rather than GetEntityObject + Load: that path reads the row but
    // records nothing. The engine's `logAccess` writes an `MJ: Audit Logs` row and stamps
    // LastUsedAt, validates Values against the credential type's schema, and serves from cache
    // instead of a load per action invocation.
    await CredentialEngine.Instance.Config(false, contextUser);

    const credential = CredentialEngine.Instance.Credentials.find(
        (c) => c.ID.toLowerCase() === row.CredentialID!.toLowerCase(),
    );
    if (!credential) {
        LogError(`resolveApolloAPIKey: MJ: Credentials record ${row.CredentialID} could not be loaded.`);
        return null;
    }
    // Kept explicitly: the engine filters IsActive on its by-NAME path only, and this resolves by
    // ID. Relying on the engine here would silently accept an inactive credential.
    if (credential.IsActive === false) {
        LogError(`resolveApolloAPIKey: MJ: Credentials record '${credential.Name}' is inactive.`);
        return null;
    }

    let values: Record<string, string> | undefined;
    try {
        const resolved = await CredentialEngine.Instance.getCredential<Record<string, string>>(credential.Name, {
            credentialId: row.CredentialID,
            contextUser,
            subsystem: 'Apollo',
        });
        values = resolved.values;
    } catch (err) {
        LogError(
            `resolveApolloAPIKey: MJ: Credentials record '${credential.Name}' could not be resolved — ` +
            `${err instanceof Error ? err.message : String(err)}`,
        );
        return null;
    }

    const apiKey = ExtractApolloKey(values ? JSON.stringify(values) : null, credential.Name);
    if (!apiKey) {
        LogError(`resolveApolloAPIKey: MJ: Credentials record '${credential.Name}' contains no apiKey value.`);
        return null;
    }
    return { apiKey, source: 'credential', companyIntegrationID: row.ID };
}
