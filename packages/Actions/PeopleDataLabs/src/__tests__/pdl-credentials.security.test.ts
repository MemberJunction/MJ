/**
 * F-35 security regression tests for PeopleDataLabs multi-company credential isolation (`credentials.ts`):
 * - Missing, anonymous, or impersonated `contextUser` fails closed when `CompanyID` is supplied
 *   (and never silently falls through to `PDL_API_KEY`).
 * - Caller lacking `MJ: Company Integrations` Read permission or encountering a `RunView` permission
 *   failure is rejected (never falling back to `systemUser` or `PDL_API_KEY`).
 * - `RunView` executes strictly under `contextUser`, verifies `row.CompanyID` matches `companyID`,
 *   rejects non-PDL credential types (e.g., `GitHub App`, `MCP OAuth Token`), passes
 *   `expectedCredentialTypes` + `requireCallerAuthorization: true` to `CredentialEngine.GetCredential`,
 *   and rejects credentials bound to another `ownerUserId`.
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
        systemUser: { ID: 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E', Name: 'System', Email: 'not.set@nowhere.com', Type: 'Owner' } as Record<string, unknown> | null,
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

process.env.PDL_API_KEY = 'env-fallback-key-must-not-leak';
const { PDL_ALLOWED_CREDENTIAL_TYPES, ResolvePDLAPIKey } = await import('../credentials.js');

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

describe('F-35: PeopleDataLabs multi-company credential isolation', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        authState.alsImpersonated = false;
        credState.rows = [
            { ID: CRED_ID, Name: 'Company A PDL Key', IsActive: true, CredentialTypeID: 'type-apikey', CredentialType: 'API Key' },
        ];
    });

    it('rejects missing, anonymous, and impersonated contextUser when CompanyID is supplied (never falls back to PDL_API_KEY)', async () => {
        await expect(ResolvePDLAPIKey(COMPANY_A_ID, undefined)).rejects.toThrow(/non-impersonated/i);

        const anonymous = { ID: '273910DF-28F1-45C1-A8F8-6E9AD8E5F008', IsMagicLinkAnonymous: true } as unknown as UserInfo;
        await expect(ResolvePDLAPIKey(COMPANY_A_ID, anonymous)).rejects.toThrow(/non-impersonated/i);

        const impersonated = {
            ...alice,
            ImpersonationContext: { Mode: 'ActAs', TargetUserID: alice.ID },
        } as unknown as UserInfo;
        await expect(ResolvePDLAPIKey(COMPANY_A_ID, impersonated)).rejects.toThrow(/non-impersonated/i);

        expect(runViewMock).not.toHaveBeenCalled();
    });

    it('rejects callers lacking MJ: Company Integrations read permission without falling back to PDL_API_KEY', async () => {
        await expect(
            ResolvePDLAPIKey(COMPANY_A_ID, alice, providerWithCanRead(false))
        ).rejects.toThrow(/MJ: Company Integrations/i);
        expect(runViewMock).not.toHaveBeenCalled();
    });

    it('fails closed when RunView denies access to another company integration instead of falling back to PDL_API_KEY', async () => {
        runViewMock.mockResolvedValueOnce({ Success: false, ErrorMessage: 'Access denied by RLS' });

        await expect(
            ResolvePDLAPIKey(COMPANY_B_ID, alice, providerWithCanRead(true))
        ).rejects.toThrow(/Access denied by RLS/);

        expect(runViewMock).toHaveBeenCalledWith(expect.any(Object), alice);
    });

    it('rejects a returned CompanyIntegration row whose CompanyID does not match requested CompanyID', async () => {
        runViewMock.mockResolvedValueOnce({
            Success: true,
            Results: [{ ID: CI_ID, CompanyID: COMPANY_B_ID, CredentialID: CRED_ID }],
        });

        await expect(
            ResolvePDLAPIKey(COMPANY_A_ID, alice, providerWithCanRead(true))
        ).rejects.toThrow(/does not belong to company/i);
        expect(getCredentialMock).not.toHaveBeenCalled();
    });

    it('rejects a non-PDL credential type (e.g. MCP OAuth Token) linked on CompanyIntegration', async () => {
        runViewMock.mockResolvedValueOnce({
            Success: true,
            Results: [{ ID: CI_ID, CompanyID: COMPANY_A_ID, CredentialID: CRED_ID }],
        });
        credState.rows = [
            { ID: CRED_ID, Name: 'Victim MCP Token', IsActive: true, CredentialTypeID: 'type-mcp', CredentialType: 'MCP OAuth Token' },
        ];

        await expect(
            ResolvePDLAPIKey(COMPANY_A_ID, alice, providerWithCanRead(true))
        ).rejects.toThrow(/not permitted for People Data Labs/i);
        expect(getCredentialMock).not.toHaveBeenCalled();
    });

    it('passes expectedCredentialTypes and requireCallerAuthorization: true to CredentialEngine.GetCredential and resolves authorized key', async () => {
        const provider = providerWithCanRead(true);
        runViewMock.mockResolvedValueOnce({
            Success: true,
            Results: [{ ID: CI_ID, CompanyID: COMPANY_A_ID, CredentialID: CRED_ID }],
        });
        getCredentialMock.mockResolvedValueOnce({
            values: { apiKey: 'pdl-company-a-secret' },
        });

        const resolved = await ResolvePDLAPIKey(COMPANY_A_ID, alice, provider);
        expect(resolved).toEqual({
            apiKey: 'pdl-company-a-secret',
            source: 'credential',
            companyIntegrationID: CI_ID,
        });
        expect(runViewMock).toHaveBeenCalledWith(expect.any(Object), alice);
        expect(getCredentialMock).toHaveBeenCalledWith('Company A PDL Key', {
            credentialId: CRED_ID,
            contextUser: alice,
            subsystem: 'PeopleDataLabs',
            expectedCredentialTypes: PDL_ALLOWED_CREDENTIAL_TYPES,
            requireCallerAuthorization: true,
        });
    });

    it('rejects credentials carrying another user ownerUserId', async () => {
        runViewMock.mockResolvedValueOnce({
            Success: true,
            Results: [{ ID: CI_ID, CompanyID: COMPANY_A_ID, CredentialID: CRED_ID }],
        });
        getCredentialMock.mockResolvedValueOnce({
            values: { apiKey: 'pdl-other-user', ownerUserId: '99999999-9999-4999-8999-999999999999' },
        });

        await expect(
            ResolvePDLAPIKey(COMPANY_A_ID, alice, providerWithCanRead(true))
        ).rejects.toThrow(/belongs to another user/i);
    });

    it('P1-4 & P1-2: rejects undefined, anonymous, direct-impersonated, and ALS-impersonated contextUser EVEN when companyID is omitted (never falls back to PDL_API_KEY)', async () => {
        await expect(ResolvePDLAPIKey(null, undefined)).rejects.toThrow(/non-impersonated/i);

        const anonymous = { ID: '273910DF-28F1-45C1-A8F8-6E9AD8E5F008', IsMagicLinkAnonymous: true } as unknown as UserInfo;
        await expect(ResolvePDLAPIKey(null, anonymous)).rejects.toThrow(/non-impersonated/i);

        const impersonated = {
            ...alice,
            ImpersonationContext: { Mode: 'ActAs', TargetUserID: alice.ID },
        } as unknown as UserInfo;
        await expect(ResolvePDLAPIKey(null, impersonated)).rejects.toThrow(/non-impersonated/i);

        authState.alsImpersonated = true;
        await expect(ResolvePDLAPIKey(null, alice)).rejects.toThrow(/non-impersonated/i);
        await expect(ResolvePDLAPIKey(COMPANY_A_ID, alice, providerWithCanRead(true))).rejects.toThrow(/non-impersonated/i);
        authState.alsImpersonated = false;

        // Authenticated non-impersonated user with omitted companyID gets env key
        const envResolved = await ResolvePDLAPIKey(null, alice);
        expect(envResolved).toEqual({
            apiKey: 'env-fallback-key-must-not-leak',
            source: 'environment',
            companyIntegrationID: null,
        });
    });

    it('P1-4: fails closed when explicit companyID misses (RLS empty result, non-UUID, or missing CredentialID) instead of falling back to PDL_API_KEY', async () => {
        // Non-UUID CompanyID
        await expect(ResolvePDLAPIKey('not-a-uuid', alice, providerWithCanRead(true))).rejects.toThrow(/not a valid UUID/i);

        // RLS returns { Success: true, Results: [] }
        runViewMock.mockResolvedValueOnce({ Success: true, Results: [] });
        await expect(ResolvePDLAPIKey(COMPANY_B_ID, alice, providerWithCanRead(true))).rejects.toThrow(
            /No active 'People Data Labs' integration found/i
        );

        // Row with null CredentialID
        runViewMock.mockResolvedValueOnce({
            Success: true,
            Results: [{ ID: CI_ID, CompanyID: COMPANY_A_ID, CredentialID: null }],
        });
        await expect(ResolvePDLAPIKey(COMPANY_A_ID, alice, providerWithCanRead(true))).rejects.toThrow(/no CredentialID/i);
    });

    it('P0-A (F-33 & F-05): denies plain UI user with MJ: Companies Read = true when lacking MJ: Company Integrations or MJ: Credentials Read (never elevates to systemUser or sets requireCallerAuthorization: false)', async () => {
        const companiesOnlyProvider = providerWithCanRead(false, { canReadCompanies: true, canReadCredentials: false });
        await expect(ResolvePDLAPIKey(COMPANY_A_ID, alice, companiesOnlyProvider)).rejects.toThrow(/MJ: Company Integrations/i);
        expect(runViewMock).not.toHaveBeenCalled();
        expect(getCredentialMock).not.toHaveBeenCalled();

        // Even with MJ: Company Integrations Read = true, lacking MJ: Credentials Read MUST fail closed
        const ciOnlyProvider = providerWithCanRead(true, { canReadCompanies: true, canReadCredentials: false });
        runViewMock.mockResolvedValueOnce({
            Success: true,
            Results: [{ ID: CI_ID, CompanyID: COMPANY_A_ID, CredentialID: CRED_ID }],
        });
        await expect(ResolvePDLAPIKey(COMPANY_A_ID, alice, ciOnlyProvider)).rejects.toThrow(/MJ: Credentials/i);
        expect(getCredentialMock).not.toHaveBeenCalled();

        // Authorized caller with both MJ: Company Integrations + MJ: Credentials Read (or Owner role) succeeds under own contextUser with requireCallerAuthorization: true
        const authorizedProvider = providerWithCanRead(true, { canReadCompanies: true, canReadCredentials: true });
        runViewMock.mockResolvedValueOnce({
            Success: true,
            Results: [{ ID: CI_ID, CompanyID: COMPANY_A_ID, CredentialID: CRED_ID }],
        });
        getCredentialMock.mockResolvedValueOnce({ values: { apiKey: 'pdl-authorized-company-a-key' } });
        const resolved = await ResolvePDLAPIKey(COMPANY_A_ID, alice, authorizedProvider);
        expect(resolved).toEqual({
            apiKey: 'pdl-authorized-company-a-key',
            source: 'credential',
            companyIntegrationID: CI_ID,
        });
        expect(credConfigMock).toHaveBeenCalledWith(false, alice, authorizedProvider);
        expect(getCredentialMock).toHaveBeenCalledWith('Company A PDL Key', {
            credentialId: CRED_ID,
            contextUser: alice,
            subsystem: 'PeopleDataLabs',
            expectedCredentialTypes: PDL_ALLOWED_CREDENTIAL_TYPES,
            requireCallerAuthorization: true,
        });
    });
});
