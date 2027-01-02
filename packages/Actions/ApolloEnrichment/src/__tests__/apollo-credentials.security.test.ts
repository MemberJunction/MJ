/**
 * F-35, P1-2, P1-4, and P1-5 security regression tests for ApolloEnrichment credential resolution (`lists/credentials.ts`):
 * - Missing, anonymous, direct-impersonated, and ALS-impersonated `contextUser` fail closed on ALL paths,
 *   including when `companyID` is omitted (never falling back to `APOLLO_API_KEY`).
 * - Explicit `companyID` fails closed on non-UUID input, RLS empty result, `RunView` failure, mismatched
 *   `row.CompanyID`, missing `CredentialID`, inactive/unloaded/wrong-type credential, or cross-user `ownerUserId`
 *   (never silently falling back to `APOLLO_API_KEY`).
 * - Enforces `APOLLO_ALLOWED_CREDENTIAL_TYPES`, `IsActive`, and `requireCallerAuthorization: true`
 *   via `CredentialEngine.GetCredential`.
 * - P0-A: plain `UI` callers with `MJ: Companies` Read = true but lacking `MJ: Company Integrations` /
 *   `MJ: Credentials` Read are denied (fail-closed) rather than elevated to `systemUser`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';

const { runViewMock, getCredentialMock, credConfigMock, credState, authState } = vi.hoisted(() => ({
    runViewMock: vi.fn(),
    getCredentialMock: vi.fn(),
    credConfigMock: vi.fn(),
    credState: {
        rows: [] as Array<{ ID: string; Name: string; IsActive: boolean; CredentialTypeID?: string; CredentialType?: string }>,
        types: [
            { ID: 'type-apikey', Name: 'API Key' },
            { ID: 'type-mcp', Name: 'MCP OAuth Token' },
        ],
    },
    authState: {
        alsImpersonated: false,
        systemUser: {
            ID: 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E',
            Name: 'System',
            Email: 'not.set@nowhere.com',
            Type: 'Owner',
        } as Record<string, unknown> | null,
    },
}));

vi.mock('@memberjunction/global', () => ({
    EscapeSQLString: (v: string | null | undefined) => String(v ?? '').replace(/'/g, "''"),
    IsValidUUID: (v: string | null | undefined) =>
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v ?? '').trim()),
    UUIDsEqual: (a: string | null | undefined, b: string | null | undefined) =>
        Boolean(a && b && a.trim().toLowerCase() === b.trim().toLowerCase()),
}));

vi.mock('@memberjunction/core', () => {
    class MockRunView {
        public static FromMetadataProvider(): MockRunView {
            return new MockRunView();
        }
        public RunView(params: unknown, contextUser?: unknown): Promise<unknown> {
            return runViewMock(params, contextUser);
        }
    }
    return {
        EntityPermissionType: { Read: 'Read', Create: 'Create', Update: 'Update', Delete: 'Delete' },
        ImpersonationEntityPolicy: {
            Instance: {
                IsImpersonated: () => authState.alsImpersonated,
            },
        },
        IsAnonymousPrincipal: (u: { ID?: string; IsMagicLinkAnonymous?: boolean; WidgetGuestContext?: unknown } | null | undefined) =>
            !u || u.IsMagicLinkAnonymous === true || Boolean(u.WidgetGuestContext) || u.ID === '273910DF-28F1-45C1-A8F8-6E9AD8E5F008',
        IsOwnerOrSystemUser: (u: { ID?: string; Type?: string; IsOwner?: boolean } | null | undefined) =>
            Boolean(u && (u.IsOwner === true || u.Type?.toLowerCase() === 'owner' || u.ID === 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E')),
        WellKnownUserSource: {
            Instance: {
                GetSystemUser: vi.fn(async () => authState.systemUser),
            },
        },
        Metadata: { Provider: undefined },
        LogError: vi.fn(),
        LogStatus: vi.fn(),
        RunView: MockRunView,
    };
});

vi.mock('@memberjunction/credentials', () => ({
    CredentialEngine: {
        Instance: {
            Config: (...args: unknown[]) => credConfigMock(...args),
            get Credentials() {
                return credState.rows;
            },
            get CredentialTypes() {
                return credState.types;
            },
            GetCredential: (...args: unknown[]) => getCredentialMock(...args),
        },
    },
}));

process.env.APOLLO_API_KEY = 'apollo-env-fallback-must-not-leak';
const { APOLLO_ALLOWED_CREDENTIAL_TYPES, ResolveApolloAPIKey } = await import('../lists/credentials.js');

const COMPANY_A_ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const COMPANY_B_ID = 'bbbbbbbb-0000-4000-8000-000000000002';
const CI_ID = 'cccccccc-0000-4000-8000-000000000001';
const CRED_ID = 'dddddddd-0000-4000-8000-000000000001';

const alice = { ID: '11111111-1111-4111-8111-111111111111', Name: 'Alice', Email: 'alice@contoso.com' } as unknown as UserInfo;

function providerWithCanRead(
    canReadCompanyIntegrations: boolean,
    options: { canReadCompanies?: boolean; canReadCredentials?: boolean } = {},
): IMetadataProvider {
    return {
        EntityByName: (name: string) => {
            if (name === 'MJ: Company Integrations') {
                return {
                    ID: 'ci-entity',
                    Name: 'MJ: Company Integrations',
                    CheckPermissions: () => canReadCompanyIntegrations,
                };
            }
            if (name === 'MJ: Companies' && options.canReadCompanies !== undefined) {
                return {
                    ID: 'co-entity',
                    Name: 'MJ: Companies',
                    CheckPermissions: () => options.canReadCompanies === true,
                };
            }
            if (name === 'MJ: Credentials' && options.canReadCredentials !== undefined) {
                return {
                    ID: 'cred-entity',
                    Name: 'MJ: Credentials',
                    CheckPermissions: () => options.canReadCredentials === true,
                };
            }
            return undefined;
        },
    } as unknown as IMetadataProvider;
}

describe('F-35 / P1-4 / P1-5: ApolloEnrichment multi-company credential isolation', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        authState.alsImpersonated = false;
        credState.rows = [
            { ID: CRED_ID, Name: 'Company A Apollo Key', IsActive: true, CredentialTypeID: 'type-apikey', CredentialType: 'API Key' },
        ];
    });

    it('rejects missing, anonymous, direct-impersonated, and ALS-impersonated contextUser on both CompanyID and env-fallback paths', async () => {
        const anonymous = { ID: '273910DF-28F1-45C1-A8F8-6E9AD8E5F008', IsMagicLinkAnonymous: true } as unknown as UserInfo;
        const impersonated = {
            ...alice,
            ImpersonationContext: { Mode: 'ActAs', TargetUserID: alice.ID },
        } as unknown as UserInfo;

        await expect(ResolveApolloAPIKey(null, undefined)).rejects.toThrow(/non-impersonated/i);
        await expect(ResolveApolloAPIKey(null, anonymous)).rejects.toThrow(/non-impersonated/i);
        await expect(ResolveApolloAPIKey(null, impersonated)).rejects.toThrow(/non-impersonated/i);
        await expect(ResolveApolloAPIKey(COMPANY_A_ID, undefined)).rejects.toThrow(/non-impersonated/i);
        await expect(ResolveApolloAPIKey(COMPANY_A_ID, anonymous)).rejects.toThrow(/non-impersonated/i);
        await expect(ResolveApolloAPIKey(COMPANY_A_ID, impersonated)).rejects.toThrow(/non-impersonated/i);

        authState.alsImpersonated = true;
        await expect(ResolveApolloAPIKey(null, alice)).rejects.toThrow(/non-impersonated/i);
        await expect(ResolveApolloAPIKey(COMPANY_A_ID, alice, providerWithCanRead(true))).rejects.toThrow(/non-impersonated/i);
        authState.alsImpersonated = false;

        expect(runViewMock).not.toHaveBeenCalled();

        // Authenticated non-impersonated caller with omitted companyID gets environment key
        const envKey = await ResolveApolloAPIKey(null, alice);
        expect(envKey).toEqual({
            apiKey: 'apollo-env-fallback-must-not-leak',
            source: 'environment',
            companyIntegrationID: null,
        });
    });

    it('rejects callers lacking MJ: Company Integrations read permission (and MJ: Companies read) without falling back to APOLLO_API_KEY', async () => {
        await expect(
            ResolveApolloAPIKey(COMPANY_A_ID, alice, providerWithCanRead(false))
        ).rejects.toThrow(/MJ: Company Integrations/i);
        expect(runViewMock).not.toHaveBeenCalled();
    });

    it('fails closed on non-UUID CompanyID, RunView error, empty RLS results, mismatched CompanyID, or missing CredentialID (never falling back to APOLLO_API_KEY)', async () => {
        const provider = providerWithCanRead(true);

        await expect(ResolveApolloAPIKey("x' OR '1'='1", alice, provider)).rejects.toThrow(/not a valid UUID/i);

        runViewMock.mockResolvedValueOnce({ Success: false, ErrorMessage: 'Access denied by RLS' });
        await expect(ResolveApolloAPIKey(COMPANY_B_ID, alice, provider)).rejects.toThrow(/Access denied by RLS/);

        runViewMock.mockResolvedValueOnce({ Success: true, Results: [] });
        await expect(ResolveApolloAPIKey(COMPANY_B_ID, alice, provider)).rejects.toThrow(/No active 'Apollo' integration found/i);

        runViewMock.mockResolvedValueOnce({
            Success: true,
            Results: [{ ID: CI_ID, CompanyID: COMPANY_B_ID, CredentialID: CRED_ID }],
        });
        await expect(ResolveApolloAPIKey(COMPANY_A_ID, alice, provider)).rejects.toThrow(/does not belong to company/i);

        runViewMock.mockResolvedValueOnce({
            Success: true,
            Results: [{ ID: CI_ID, CompanyID: COMPANY_A_ID, CredentialID: null }],
        });
        await expect(ResolveApolloAPIKey(COMPANY_A_ID, alice, provider)).rejects.toThrow(/no CredentialID/i);

        expect(getCredentialMock).not.toHaveBeenCalled();
    });

    it('enforces IsActive, expectedCredentialTypes, GetCredential errors, and ownerUserId isolation without falling back to APOLLO_API_KEY', async () => {
        const provider = providerWithCanRead(true);

        // Inactive credential
        runViewMock.mockResolvedValueOnce({
            Success: true,
            Results: [{ ID: CI_ID, CompanyID: COMPANY_A_ID, CredentialID: CRED_ID }],
        });
        credState.rows = [
            { ID: CRED_ID, Name: 'Revoked Apollo Key', IsActive: false, CredentialTypeID: 'type-apikey', CredentialType: 'API Key' },
        ];
        await expect(ResolveApolloAPIKey(COMPANY_A_ID, alice, provider)).rejects.toThrow(/inactive/i);

        // Disallowed credential type (MCP OAuth Token)
        runViewMock.mockResolvedValueOnce({
            Success: true,
            Results: [{ ID: CI_ID, CompanyID: COMPANY_A_ID, CredentialID: CRED_ID }],
        });
        credState.rows = [
            { ID: CRED_ID, Name: 'Victim MCP Token', IsActive: true, CredentialTypeID: 'type-mcp', CredentialType: 'MCP OAuth Token' },
        ];
        await expect(ResolveApolloAPIKey(COMPANY_A_ID, alice, provider)).rejects.toThrow(/not permitted for Apollo/i);

        // CredentialEngine.GetCredential error fails closed instead of falling back
        credState.rows = [
            { ID: CRED_ID, Name: 'Company A Apollo Key', IsActive: true, CredentialTypeID: 'type-apikey', CredentialType: 'API Key' },
        ];
        runViewMock.mockResolvedValueOnce({
            Success: true,
            Results: [{ ID: CI_ID, CompanyID: COMPANY_A_ID, CredentialID: CRED_ID }],
        });
        getCredentialMock.mockRejectedValueOnce(new Error('Credential expired'));
        await expect(ResolveApolloAPIKey(COMPANY_A_ID, alice, provider)).rejects.toThrow(/Credential expired/);

        // Cross-user ownerUserId rejected
        runViewMock.mockResolvedValueOnce({
            Success: true,
            Results: [{ ID: CI_ID, CompanyID: COMPANY_A_ID, CredentialID: CRED_ID }],
        });
        getCredentialMock.mockResolvedValueOnce({
            values: { apiKey: 'apollo-other-user', ownerUserId: '99999999-9999-4999-8999-999999999999' },
        });
        await expect(ResolveApolloAPIKey(COMPANY_A_ID, alice, provider)).rejects.toThrow(/belongs to another user/i);
    });

    it('resolves authorized company key with expectedCredentialTypes and requireCallerAuthorization: true', async () => {
        const provider = providerWithCanRead(true);
        runViewMock.mockResolvedValueOnce({
            Success: true,
            Results: [{ ID: CI_ID, CompanyID: COMPANY_A_ID, CredentialID: CRED_ID }],
        });
        getCredentialMock.mockResolvedValueOnce({
            values: { apiKey: 'apollo-company-a-secret' },
        });

        const resolved = await ResolveApolloAPIKey(COMPANY_A_ID, alice, provider);
        expect(resolved).toEqual({
            apiKey: 'apollo-company-a-secret',
            source: 'credential',
            companyIntegrationID: CI_ID,
        });
        expect(getCredentialMock).toHaveBeenCalledWith('Company A Apollo Key', {
            credentialId: CRED_ID,
            contextUser: alice,
            subsystem: 'Apollo',
            expectedCredentialTypes: APOLLO_ALLOWED_CREDENTIAL_TYPES,
            requireCallerAuthorization: true,
        });
    });

    it('P0-A (F-33 & F-05): denies plain UI user with MJ: Companies Read = true when lacking MJ: Company Integrations or MJ: Credentials Read (never elevates to systemUser or sets requireCallerAuthorization: false)', async () => {
        const companiesOnlyProvider = providerWithCanRead(false, { canReadCompanies: true, canReadCredentials: false });
        await expect(ResolveApolloAPIKey(COMPANY_A_ID, alice, companiesOnlyProvider)).rejects.toThrow(/MJ: Company Integrations/i);
        expect(runViewMock).not.toHaveBeenCalled();
        expect(getCredentialMock).not.toHaveBeenCalled();

        // Even with MJ: Company Integrations Read = true, lacking MJ: Credentials Read MUST fail closed
        const ciOnlyProvider = providerWithCanRead(true, { canReadCompanies: true, canReadCredentials: false });
        runViewMock.mockResolvedValueOnce({
            Success: true,
            Results: [{ ID: CI_ID, CompanyID: COMPANY_A_ID, CredentialID: CRED_ID }],
        });
        await expect(ResolveApolloAPIKey(COMPANY_A_ID, alice, ciOnlyProvider)).rejects.toThrow(/MJ: Credentials/i);
        expect(getCredentialMock).not.toHaveBeenCalled();

        // Authorized caller with both MJ: Company Integrations + MJ: Credentials Read succeeds under own contextUser with requireCallerAuthorization: true
        const authorizedProvider = providerWithCanRead(true, { canReadCompanies: true, canReadCredentials: true });
        runViewMock.mockResolvedValueOnce({
            Success: true,
            Results: [{ ID: CI_ID, CompanyID: COMPANY_A_ID, CredentialID: CRED_ID }],
        });
        getCredentialMock.mockResolvedValueOnce({ values: { apiKey: 'apollo-authorized-company-a-key' } });
        const resolved = await ResolveApolloAPIKey(COMPANY_A_ID, alice, authorizedProvider);
        expect(resolved).toEqual({
            apiKey: 'apollo-authorized-company-a-key',
            source: 'credential',
            companyIntegrationID: CI_ID,
        });
        expect(credConfigMock).toHaveBeenCalledWith(false, alice, authorizedProvider);
        expect(getCredentialMock).toHaveBeenCalledWith('Company A Apollo Key', {
            credentialId: CRED_ID,
            contextUser: alice,
            subsystem: 'Apollo',
            expectedCredentialTypes: APOLLO_ALLOWED_CREDENTIAL_TYPES,
            requireCallerAuthorization: true,
        });
    });
});
