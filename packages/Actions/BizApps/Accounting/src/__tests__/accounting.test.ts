import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock external dependencies
vi.mock('@memberjunction/actions', () => ({
    BaseAction: class BaseAction {
        async Run(params: unknown): Promise<unknown> {
            return (this as unknown as { InternalRunAction(p: unknown): Promise<unknown> }).InternalRunAction(params);
        }
        protected async InternalRunAction(): Promise<unknown> { return {}; }
    }
}));

vi.mock('@memberjunction/global', () => ({
    RegisterClass: () => (target: unknown) => target,
    UUIDsEqual: (a: string, b: string) => a === b,
    IsValidUUID: (value: string | null | undefined) =>
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(value ?? '').trim()),
    EscapeSQLString: (value: string | null | undefined) => String(value ?? '').replace(/'/g, "''"),
    MJGlobal: {
        Instance: {
            ClassFactory: {
                TryCreateInstance: vi.fn(() => ({ Resolved: false, Instance: null })),
            },
        },
    },
}));

const accountingAuthState = vi.hoisted(() => ({
    alsImpersonated: false,
    systemUser: { ID: 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E', Name: 'System', Email: 'not.set@nowhere.com', Type: 'Owner' } as Record<string, unknown> | null,
}));

vi.mock('@memberjunction/core', () => ({
    UserInfo: class UserInfo {},
    EntityPermissionType: { Read: 'Read', Create: 'Create', Update: 'Update', Delete: 'Delete' },
    ImpersonationEntityPolicy: {
        Instance: {
            IsImpersonated: () => accountingAuthState.alsImpersonated,
        },
    },
    IsAnonymousPrincipal: (u: { ID?: string; IsMagicLinkAnonymous?: boolean; WidgetGuestContext?: unknown } | null | undefined) =>
        !u || u.IsMagicLinkAnonymous === true || Boolean(u.WidgetGuestContext) || u.ID === '273910DF-28F1-45C1-A8F8-6E9AD8E5F008',
    IsOwnerOrSystemUser: (u: { ID?: string; Type?: string; IsOwner?: boolean } | null | undefined) =>
        Boolean(u && (u.IsOwner === true || u.Type?.toLowerCase() === 'owner' || u.ID === 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E')),
    WellKnownUserSource: {
        Instance: {
            GetSystemUser: vi.fn(async () => accountingAuthState.systemUser),
        },
    },
    Metadata: vi.fn().mockImplementation(() => ({
        GetEntityObject: vi.fn()
    })),
    RunView: vi.fn().mockImplementation(() => ({
        RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] })
    }))
}));

vi.mock('@memberjunction/core-entities', () => ({
    MJCompanyIntegrationEntity: class MJCompanyIntegrationEntity {
        CompanyID: string = '';
        AccessToken: string | null = null;
        RefreshToken: string | null = null;
        TokenExpirationDate: string | null = null;
        APIKey: string | null = null;
        ExternalSystemID: string | null = null;
        CustomAttribute1: string | null = null;
        NavigationBaseURL: string | null = null;
    },
    MJIntegrationEntity: class MJIntegrationEntity {
        NavigationBaseURL: string | null = null;
    }
}));

vi.mock('@memberjunction/actions-base', () => ({
    ActionParam: class ActionParam {
        Name: string = '';
        Value: unknown = null;
        Type: string = 'Input';
    },
    ActionResultSimple: class ActionResultSimple {},
    RunActionParams: class RunActionParams {
        Params: unknown[] = [];
        ContextUser: unknown = null;
    }
}));

import { MJGlobal } from '@memberjunction/global';
import { Metadata, RunView, type UserInfo } from '@memberjunction/core';
import type { RunActionParams } from '@memberjunction/actions-base';
import { BaseAccountingAction } from '../base/base-accounting-action';
import { QuickBooksBaseAction } from '../providers/quickbooks/quickbooks-base.action';
import {
    ACCOUNTING_ERP_INTEGRATION_ALIASES,
    ACCOUNTING_VERBS,
    CanonicalERPIntegrationName,
    ERP_INTEGRATION,
    ERPIntegrationNameAliases,
    ErpPluginKey,
} from '../constants';
import { GetBudgetAction } from '../verbs/get-budget.action';
import { GetVendorBillsAction } from '../verbs/get-vendor-bills.action';

const COMPANY_ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const OTHER_COMPANY_ID = 'aaaaaaaa-0000-4000-8000-000000000002';
const CI_PROD = 'cccccccc-0000-4000-8000-000000000001';
const CI_UAT = 'cccccccc-0000-4000-8000-000000000002';
const TEST_USER = {
    ID: '11111111-1111-4111-8111-111111111111',
    Name: 'Accounting Tester',
    Email: 'acct@contoso.com',
    Type: 'User',
} as unknown as UserInfo;

type Row = Record<string, unknown>;

/** Every `new RunView()` returns a RunView() that resolves to `results`. */
function mockRunViewResults(results: Row[]) {
    const runViewFn = vi.fn().mockResolvedValue({ Success: true, Results: results });
    vi.mocked(RunView).mockImplementation(function (this: unknown) {
        return { RunView: runViewFn };
    } as never);
    return runViewFn;
}

/** `GetEntityObject('MJ: Company Integrations').Load(id)` fills the entity from `record`, or returns false when null. */
function mockCompanyIntegrationLoad(record: Row | null) {
    const loadFn = vi.fn(async function (this: Row, _id: string) {
        if (!record) {
            return false;
        }
        Object.assign(this, record);
        return true;
    });
    const getEntityObject = vi.fn(async () => ({ Load: loadFn }));
    vi.mocked(Metadata).mockImplementation(function (this: unknown) {
        return { GetEntityObject: getEntityObject };
    } as never);
    return { loadFn, getEntityObject };
}

function bcRow(id: string, name: string, integration: string, overrides: Row = {}): Row {
    return {
        ID: id,
        Name: name,
        CompanyID: COMPANY_ID,
        IntegrationID: 'int-bc',
        Integration: integration,
        IsActive: true,
        ...overrides,
    };
}

// Create a concrete subclass for testing abstract BaseAccountingAction
class TestAccountingAction extends BaseAccountingAction {
    protected accountingProvider = 'TestProvider';
    protected integrationName = 'Test Integration';

    protected async InternalRunAction(): Promise<{ Success: boolean; ResultCode: string }> {
        return { Success: true, ResultCode: 'SUCCESS' };
    }
}

// Looks connections up the way the Business Central plugins do, without their HTTP layer.
class TestBCLookupAction extends BaseAccountingAction {
    protected accountingProvider = 'Business Central';
    protected integrationName: string = ERP_INTEGRATION.BusinessCentral;

    protected async InternalRunAction(): Promise<{ Success: boolean; ResultCode: string }> {
        return { Success: true, ResultCode: 'SUCCESS' };
    }
}

describe('ERP integration aliases', () => {
    it('should list the connector and legacy Business Central names after the canonical one', () => {
        expect(ERPIntegrationNameAliases(ERP_INTEGRATION.BusinessCentral)).toEqual([
            'Microsoft Dynamics 365 Business Central',
            'business-central',
            'BusinessCentral',
        ]);
    });

    it('should map any alias, in any case, back to the canonical provider name', () => {
        expect(CanonicalERPIntegrationName('business-central')).toBe(ERP_INTEGRATION.BusinessCentral);
        expect(CanonicalERPIntegrationName('BUSINESSCENTRAL')).toBe(ERP_INTEGRATION.BusinessCentral);
        expect(CanonicalERPIntegrationName('QuickBooks Online')).toBe(ERP_INTEGRATION.QuickBooksOnline);
        expect(CanonicalERPIntegrationName('NetSuite')).toBeUndefined();
        expect(CanonicalERPIntegrationName(null)).toBeUndefined();
    });

    it('should leave an unknown name as its own only alias', () => {
        expect(ERPIntegrationNameAliases('NetSuite')).toEqual(['NetSuite']);
    });

    it('should include every alias of every provider in the accounting name list', () => {
        expect(ACCOUNTING_ERP_INTEGRATION_ALIASES).toEqual(expect.arrayContaining([
            'QuickBooks Online',
            'Microsoft Dynamics 365 Business Central',
            'business-central',
            'BusinessCentral',
        ]));
    });
});

describe('BaseAccountingAction', () => {
    let action: TestAccountingAction;

    beforeEach(() => {
        accountingAuthState.alsImpersonated = false;
        action = new TestAccountingAction();
    });

    describe('validateAccountNumber', () => {
        it('should return true for valid account numbers', () => {
            expect(action['validateAccountNumber']('1234')).toBe(true);
            expect(action['validateAccountNumber']('100-200')).toBe(true);
            expect(action['validateAccountNumber']('100.200')).toBe(true);
        });

        it('should return false for invalid account numbers', () => {
            expect(action['validateAccountNumber']('abc')).toBe(false);
            expect(action['validateAccountNumber']('12 34')).toBe(false);
            expect(action['validateAccountNumber']('12@34')).toBe(false);
        });
    });

    describe('validateJournalEntryBalance', () => {
        it('should return true when debits equal credits', () => {
            const lines = [
                { debit: 100, credit: 0 },
                { debit: 0, credit: 100 }
            ];
            expect(action['validateJournalEntryBalance'](lines)).toBe(true);
        });

        it('should return true for small rounding differences', () => {
            const lines = [
                { debit: 100.005, credit: 0 },
                { debit: 0, credit: 100.001 }
            ];
            expect(action['validateJournalEntryBalance'](lines)).toBe(true);
        });

        it('should return false when debits do not equal credits', () => {
            const lines = [
                { debit: 100, credit: 0 },
                { debit: 0, credit: 50 }
            ];
            expect(action['validateJournalEntryBalance'](lines)).toBe(false);
        });

        it('should handle missing debit/credit values', () => {
            const lines = [
                { debit: 100 },
                { credit: 100 }
            ] as Array<{ debit?: number; credit?: number }>;
            expect(action['validateJournalEntryBalance'](lines)).toBe(true);
        });
    });

    describe('formatCurrency', () => {
        it('should format USD by default', () => {
            const result = action['formatCurrency'](1234.56);
            expect(result).toBe('$1,234.56');
        });

        it('should handle zero', () => {
            const result = action['formatCurrency'](0);
            expect(result).toBe('$0.00');
        });
    });

    describe('formatAccountingDate', () => {
        it('should format date as YYYY-MM-DD', () => {
            const date = new Date('2024-06-15T10:30:00Z');
            const result = action['formatAccountingDate'](date);
            expect(result).toBe('2024-06-15');
        });
    });

    describe('buildAccountingErrorMessage', () => {
        it('should build error message without system error', () => {
            const result = action['buildAccountingErrorMessage']('CreateJournal', 'Invalid data');
            expect(result).toBe('Accounting operation failed: CreateJournal. Invalid data');
        });

        it('should include system error when provided', () => {
            const result = action['buildAccountingErrorMessage']('CreateJournal', 'Invalid data', new Error('DB error'));
            expect(result).toContain('System error: DB error');
        });
    });

    describe('getParamValue', () => {
        it('should return param value by name', () => {
            const params = [{ Name: 'CompanyID', Value: '123', Type: 'Input' as const }];
            expect(action['getParamValue'](params, 'CompanyID')).toBe('123');
        });

        it('should return undefined for missing param', () => {
            const params = [{ Name: 'CompanyID', Value: '123', Type: 'Input' as const }];
            expect(action['getParamValue'](params, 'NonExistent')).toBeUndefined();
        });
    });

    describe('getCommonAccountingParams', () => {
        it('should return CompanyID, FiscalYear, AccountingPeriod, IntegrationName, CompanyIntegrationID', () => {
            const params = action['getCommonAccountingParams']();
            expect(params.map((p: { Name: string }) => p.Name)).toEqual([
                'CompanyID',
                'FiscalYear',
                'AccountingPeriod',
                'IntegrationName',
                'CompanyIntegrationID',
            ]);
        });
    });

    describe('getCredentialFromEnv', () => {
        it('should construct correct env key', () => {
            process.env['BIZAPPS_TESTPROVIDER_COMP1_ACCESS_TOKEN'] = 'token123';
            const result = action['getCredentialFromEnv']('COMP1', 'ACCESS_TOKEN');
            expect(result).toBe('token123');
            delete process.env['BIZAPPS_TESTPROVIDER_COMP1_ACCESS_TOKEN'];
        });

        it('should return undefined for missing env var', () => {
            const result = action['getCredentialFromEnv']('COMP1', 'MISSING_KEY');
            expect(result).toBeUndefined();
        });
    });

    describe('resolveCompanyAccountingIntegration', () => {
        it('should quote CompanyID so ExtraFilter cannot be injected', async () => {
            const { RunView } = await import('@memberjunction/core');
            const runViewFn = vi.fn().mockResolvedValue({
                Success: true,
                Results: [{
                    ID: 'ci-1',
                    CompanyID: 'comp-1',
                    IntegrationID: 'int-1',
                    Integration: 'QuickBooks Online',
                }],
            });
            vi.mocked(RunView).mockImplementation(function (this: unknown) {
                return { RunView: runViewFn };
            } as never);

            await action['resolveCompanyAccountingIntegration']("abc' OR 1=1--", TEST_USER);

            const filter = runViewFn.mock.calls[0][0].ExtraFilter as string;
            expect(filter).toContain("CompanyID = 'abc'' OR 1=1--'");
            expect(filter).toContain('IsActive = 1');
            expect(filter).toContain("'QuickBooks Online'");
            expect(filter).toContain("'Microsoft Dynamics 365 Business Central'");
        });

        it('should escape a quote in IntegrationName so it cannot widen the filter', async () => {
            const runViewFn = mockRunViewResults([]);

            await expect(action['resolveCompanyAccountingIntegration'](COMPANY_ID, TEST_USER, "x') OR (1=1"))
                .rejects.toThrow(/No active/);

            const filter = runViewFn.mock.calls[0][0].ExtraFilter as string;
            expect(filter).toBe(`CompanyID = '${COMPANY_ID}' AND IsActive = 1 AND Integration IN ('x'') OR (1=1')`);
        });

        it('should fail with AMBIGUOUS_ACCOUNTING_INTEGRATION when two ERPs are active', async () => {
            const { RunView } = await import('@memberjunction/core');
            const runViewFn = vi.fn().mockResolvedValue({
                Success: true,
                Results: [
                    { ID: 'ci-1', CompanyID: 'comp-1', IntegrationID: 'int-1', Integration: 'Microsoft Dynamics 365 Business Central' },
                    { ID: 'ci-2', CompanyID: 'comp-1', IntegrationID: 'int-2', Integration: 'QuickBooks Online' },
                ],
            });
            vi.mocked(RunView).mockImplementation(function (this: unknown) {
                return { RunView: runViewFn };
            } as never);

            await expect(action['resolveCompanyAccountingIntegration']('comp-1', TEST_USER))
                .rejects.toMatchObject({ resultCode: 'AMBIGUOUS_ACCOUNTING_INTEGRATION' });
        });

        it('should select the named integration when IntegrationName is passed', async () => {
            const { RunView } = await import('@memberjunction/core');
            const runViewFn = vi.fn().mockResolvedValue({
                Success: true,
                Results: [
                    { ID: 'ci-2', CompanyID: 'comp-1', IntegrationID: 'int-2', Integration: 'QuickBooks Online' },
                ],
            });
            vi.mocked(RunView).mockImplementation(function (this: unknown) {
                return { RunView: runViewFn };
            } as never);

            const resolved = await action['resolveCompanyAccountingIntegration']('comp-1', TEST_USER, 'QuickBooks Online');
            expect(resolved.Name).toBe('QuickBooks Online');
            expect(runViewFn.mock.calls[0][0].ExtraFilter).toContain("'QuickBooks Online'");
            expect(runViewFn.mock.calls[0][0].ExtraFilter).not.toContain('Business Central');
        });

        it('should filter on the Integration view column, not Integration.Name', async () => {
            const runViewFn = mockRunViewResults([bcRow(CI_PROD, 'BC Production', 'business-central')]);

            await action['resolveCompanyAccountingIntegration'](COMPANY_ID, TEST_USER);

            const filter = runViewFn.mock.calls[0][0].ExtraFilter as string;
            expect(filter).toContain('AND Integration IN (');
            expect(filter).not.toContain('Integration.Name');
        });

        it('should search the connector and legacy Business Central names', async () => {
            const runViewFn = mockRunViewResults([bcRow(CI_PROD, 'BC Production', 'business-central')]);

            const resolved = await action['resolveCompanyAccountingIntegration'](COMPANY_ID, TEST_USER);

            const filter = runViewFn.mock.calls[0][0].ExtraFilter as string;
            expect(filter).toContain("'business-central'");
            expect(filter).toContain("'BusinessCentral'");
            expect(resolved).toEqual({
                Name: 'business-central',
                CompanyIntegrationID: CI_PROD,
                CompanyID: COMPANY_ID,
                IntegrationID: 'int-bc',
            });
        });

        it('should expand an IntegrationName alias to every name of its provider', async () => {
            const runViewFn = mockRunViewResults([bcRow(CI_PROD, 'BC Production', 'business-central')]);

            await action['resolveCompanyAccountingIntegration'](COMPANY_ID, TEST_USER, 'business-central');

            const filter = runViewFn.mock.calls[0][0].ExtraFilter as string;
            expect(filter).toContain("'Microsoft Dynamics 365 Business Central'");
            expect(filter).toContain("'business-central'");
            expect(filter).toContain("'BusinessCentral'");
            expect(filter).not.toContain('QuickBooks');
        });

        it('should refuse two connections to the same ERP even when IntegrationName is passed', async () => {
            mockRunViewResults([
                bcRow(CI_PROD, 'BC Production', 'business-central'),
                bcRow(CI_UAT, 'BC UAT', 'business-central'),
            ]);

            const attempt = action['resolveCompanyAccountingIntegration'](COMPANY_ID, TEST_USER, 'business-central');

            await expect(attempt).rejects.toMatchObject({ resultCode: 'AMBIGUOUS_ACCOUNTING_INTEGRATION' });
            await expect(attempt).rejects.toThrow(/BC Production.*BC UAT.*Pass CompanyIntegrationID/);
        });
    });

    describe('resolveExplicitAccountingIntegration', () => {
        it('should load exactly the named connection without searching', async () => {
            const runViewFn = mockRunViewResults([]);
            const { loadFn } = mockCompanyIntegrationLoad(bcRow(CI_UAT, 'BC UAT', 'business-central'));

            const resolved = await action['resolveExplicitAccountingIntegration'](CI_UAT, COMPANY_ID, TEST_USER);

            expect(loadFn).toHaveBeenCalledWith(CI_UAT);
            expect(runViewFn).not.toHaveBeenCalled();
            expect(resolved.CompanyIntegrationID).toBe(CI_UAT);
            expect(resolved.Name).toBe('business-central');
        });

        it('should refuse a connection of a non-accounting Integration', async () => {
            mockCompanyIntegrationLoad(bcRow(CI_UAT, 'HubSpot', 'HubSpot'));

            await expect(action['resolveExplicitAccountingIntegration'](CI_UAT, COMPANY_ID, TEST_USER))
                .rejects.toMatchObject({ resultCode: 'NOT_ACCOUNTING_INTEGRATION' });
        });

        it('should refuse a connection of a different provider than IntegrationName', async () => {
            mockCompanyIntegrationLoad(bcRow(CI_UAT, 'BC UAT', 'business-central'));

            await expect(action['resolveExplicitAccountingIntegration'](CI_UAT, COMPANY_ID, TEST_USER, 'QuickBooks Online'))
                .rejects.toMatchObject({ resultCode: 'NOT_ACCOUNTING_INTEGRATION' });
        });
    });
});

describe('BaseAccountingAction.getCompanyIntegration', () => {
    let action: TestBCLookupAction;

    beforeEach(() => {
        accountingAuthState.alsImpersonated = false;
        action = new TestBCLookupAction();
    });

    it('should search active connections under every Business Central name using the Integration column', async () => {
        const runViewFn = mockRunViewResults([bcRow(CI_PROD, 'BC Production', 'business-central')]);

        const record = await action['getCompanyIntegration'](COMPANY_ID, TEST_USER);

        const filter = runViewFn.mock.calls[0][0].ExtraFilter as string;
        expect(filter).toBe(
            `CompanyID = '${COMPANY_ID}' AND IsActive = 1 AND Integration IN ('Microsoft Dynamics 365 Business Central', 'business-central', 'BusinessCentral')`
        );
        expect(filter).not.toContain('Integration.Name');
        expect(record.ID).toBe(CI_PROD);
    });

    it('should refuse more than one active connection and name them, never taking the first', async () => {
        mockRunViewResults([
            bcRow(CI_PROD, 'BC Production', 'business-central'),
            bcRow(CI_UAT, 'BC UAT', 'business-central'),
        ]);

        const attempt = action['getCompanyIntegration'](COMPANY_ID, TEST_USER);

        await expect(attempt).rejects.toThrow(
            `Company ${COMPANY_ID} has 2 active accounting connections: 'BC Production' (business-central, ID ${CI_PROD}), 'BC UAT' (business-central, ID ${CI_UAT}). Pass CompanyIntegrationID to select one.`
        );
    });

    it('should report when the company has no active connection', async () => {
        mockRunViewResults([]);

        await expect(action['getCompanyIntegration'](COMPANY_ID, TEST_USER))
            .rejects.toThrow(/No active Microsoft Dynamics 365 Business Central integration found/);
    });

    it('should load exactly the connection named by CompanyIntegrationID', async () => {
        const runViewFn = mockRunViewResults([]);
        const { loadFn, getEntityObject } = mockCompanyIntegrationLoad(bcRow(CI_UAT, 'BC UAT', 'business-central'));

        const record = await action['getCompanyIntegration'](COMPANY_ID, TEST_USER, CI_UAT);

        expect(getEntityObject).toHaveBeenCalledWith('MJ: Company Integrations', TEST_USER);
        expect(loadFn).toHaveBeenCalledWith(CI_UAT);
        expect(runViewFn).not.toHaveBeenCalled();
        expect(record.ID).toBe(CI_UAT);
    });

    it('should load the connection through the provider the request was run with', async () => {
        mockRunViewResults([]);
        mockCompanyIntegrationLoad(null);
        vi.mocked(Metadata).mockClear();
        const row = bcRow(CI_UAT, 'BC UAT', 'business-central');
        const providerGetEntityObject = vi.fn(async () => ({
            async Load(this: Row) {
                Object.assign(this, row);
                return true;
            },
        }));
        const provider = { GetEntityObject: providerGetEntityObject };

        await action.Run({ Params: [], ContextUser: TEST_USER, Provider: provider } as unknown as RunActionParams);
        const record = await action['getCompanyIntegration'](COMPANY_ID, TEST_USER, CI_UAT);

        expect(providerGetEntityObject).toHaveBeenCalledWith('MJ: Company Integrations', TEST_USER);
        expect(Metadata).not.toHaveBeenCalled();
        expect(record.ID).toBe(CI_UAT);
    });

    it('should search through the provider the request was run with', async () => {
        const runViewFn = vi.fn().mockResolvedValue({ Success: true, Results: [bcRow(CI_UAT, 'BC UAT', 'business-central')] });
        const provider = { GetEntityObject: vi.fn() };
        const fromProvider = vi.fn(() => ({ RunView: runViewFn }));
        Object.assign(RunView, { FromMetadataProvider: fromProvider });
        vi.mocked(RunView).mockClear();

        await action.Run({ Params: [], ContextUser: TEST_USER, Provider: provider } as unknown as RunActionParams);
        const record = await action['getCompanyIntegration'](COMPANY_ID, TEST_USER);

        expect(fromProvider).toHaveBeenCalledWith(provider);
        expect(RunView).not.toHaveBeenCalled();
        expect(runViewFn).toHaveBeenCalledTimes(1);
        expect(record.ID).toBe(CI_UAT);
    });

    it('should refuse a CompanyIntegrationID that belongs to another company', async () => {
        mockCompanyIntegrationLoad(bcRow(CI_UAT, 'BC UAT', 'business-central', { CompanyID: OTHER_COMPANY_ID }));

        await expect(action['getCompanyIntegration'](COMPANY_ID, TEST_USER, CI_UAT))
            .rejects.toMatchObject({ resultCode: 'COMPANY_INTEGRATION_WRONG_COMPANY' });
    });

    it('should refuse an inactive CompanyIntegrationID', async () => {
        mockCompanyIntegrationLoad(bcRow(CI_UAT, 'BC UAT', 'business-central', { IsActive: false }));

        await expect(action['getCompanyIntegration'](COMPANY_ID, TEST_USER, CI_UAT))
            .rejects.toMatchObject({ resultCode: 'COMPANY_INTEGRATION_INACTIVE' });
    });

    it('should refuse a CompanyIntegrationID of another provider', async () => {
        mockCompanyIntegrationLoad(bcRow(CI_UAT, 'QBO', 'QuickBooks Online'));

        await expect(action['getCompanyIntegration'](COMPANY_ID, TEST_USER, CI_UAT))
            .rejects.toMatchObject({ resultCode: 'NOT_ACCOUNTING_INTEGRATION' });
    });

    it('should refuse a CompanyIntegrationID that does not exist', async () => {
        mockCompanyIntegrationLoad(null);

        await expect(action['getCompanyIntegration'](COMPANY_ID, TEST_USER, CI_UAT))
            .rejects.toMatchObject({ resultCode: 'COMPANY_INTEGRATION_NOT_FOUND' });
    });

    it('should refuse a malformed CompanyIntegrationID before querying', async () => {
        const { loadFn } = mockCompanyIntegrationLoad(null);

        await expect(action['getCompanyIntegration'](COMPANY_ID, TEST_USER, "x' OR 1=1--"))
            .rejects.toMatchObject({ resultCode: 'VALIDATION_ERROR' });
        expect(loadFn).not.toHaveBeenCalled();
    });

    it('should not reuse a cached connection when a different CompanyIntegrationID is asked for', async () => {
        mockRunViewResults([bcRow(CI_PROD, 'BC Production', 'business-central')]);
        await action['getCompanyIntegration'](COMPANY_ID, TEST_USER);

        mockCompanyIntegrationLoad(bcRow(CI_UAT, 'BC UAT', 'business-central'));
        const record = await action['getCompanyIntegration'](COMPANY_ID, TEST_USER, CI_UAT);

        expect(record.ID).toBe(CI_UAT);
    });

    it('P1-2: rejects ALS-impersonated callers via ImpersonationEntityPolicy even without UserInfo.ImpersonationContext', async () => {
        accountingAuthState.alsImpersonated = true;
        const runViewFn = mockRunViewResults([bcRow(CI_PROD, 'BC Production', 'business-central')]);

        await expect(action['getCompanyIntegration'](COMPANY_ID, TEST_USER))
            .rejects.toMatchObject({ resultCode: 'COMPANY_INTEGRATION_ACCESS_DENIED' });
        expect(runViewFn).not.toHaveBeenCalled();
    });

    it('P0-A (F-33): denies a plain UI user who has MJ: Companies Read = true but lacks MJ: Company Integrations Read (never elevates to systemUser)', async () => {
        const uiRunViewFn = vi.fn(async () => ({
            Success: true,
            Results: [bcRow(CI_PROD, 'BC Production', 'business-central')],
        }));
        const provider = {
            EntityByName: (name: string) => {
                if (name === 'MJ: Company Integrations') {
                    return { ID: 'ci-e', Name: name, CheckPermissions: () => false };
                }
                if (name === 'MJ: Companies') {
                    return { ID: 'co-e', Name: name, CheckPermissions: () => true };
                }
                return undefined;
            },
            GetEntityObject: vi.fn(),
        };
        Object.assign(RunView, { FromMetadataProvider: vi.fn(() => ({ RunView: uiRunViewFn })) });

        await action.Run({ Params: [], ContextUser: TEST_USER, Provider: provider } as unknown as RunActionParams);
        await expect(action['getCompanyIntegration'](COMPANY_ID, TEST_USER))
            .rejects.toMatchObject({ resultCode: 'COMPANY_INTEGRATION_ACCESS_DENIED' });
        await expect(action['getCompanyIntegration'](COMPANY_ID, TEST_USER, CI_PROD))
            .rejects.toMatchObject({ resultCode: 'COMPANY_INTEGRATION_ACCESS_DENIED' });
        expect(uiRunViewFn).not.toHaveBeenCalled();
        expect(provider.GetEntityObject).not.toHaveBeenCalled();

        // Owner caller succeeds directly under their own contextUser (never systemUser)
        const ownerUser = {
            ID: '22222222-2222-4222-8222-222222222222',
            Name: 'Org Owner',
            Email: 'owner@contoso.com',
            Type: 'Owner',
            IsOwner: true,
        } as unknown as UserInfo;
        const ownerAction = new TestBCLookupAction();
        await ownerAction.Run({ Params: [], ContextUser: ownerUser, Provider: provider } as unknown as RunActionParams);
        const ownerRecord = await ownerAction['getCompanyIntegration'](COMPANY_ID, ownerUser);
        expect(ownerRecord.ID).toBe(CI_PROD);
        expect(uiRunViewFn).toHaveBeenCalledWith(expect.any(Object), ownerUser);
    });
});

describe('QuickBooksBaseAction', () => {
    describe('mapAccountType', () => {
        // Create test instance
        class TestQBAction extends QuickBooksBaseAction {
            protected async InternalRunAction(): Promise<{ Success: boolean; ResultCode: string }> {
                return { Success: true, ResultCode: 'SUCCESS' };
            }
        }

        let action: TestQBAction;

        beforeEach(() => {
            action = new TestQBAction();
        });

        it('should map Bank to Asset', () => {
            expect(action['mapAccountType']('Bank')).toBe('Asset');
        });

        it('should map Accounts Payable to Liability', () => {
            expect(action['mapAccountType']('Accounts Payable')).toBe('Liability');
        });

        it('should map Equity to Equity', () => {
            expect(action['mapAccountType']('Equity')).toBe('Equity');
        });

        it('should map Income to Revenue', () => {
            expect(action['mapAccountType']('Income')).toBe('Revenue');
        });

        it('should map Expense to Expense', () => {
            expect(action['mapAccountType']('Expense')).toBe('Expense');
        });

        it('should return Other for unknown types', () => {
            expect(action['mapAccountType']('Unknown')).toBe('Other');
        });
    });

    describe('parseQBODate', () => {
        class TestQBAction extends QuickBooksBaseAction {
            protected async InternalRunAction(): Promise<{ Success: boolean; ResultCode: string }> {
                return { Success: true, ResultCode: 'SUCCESS' };
            }
        }

        it('should parse QBO date format', () => {
            const action = new TestQBAction();
            const date = action['parseQBODate']('2024-06-15');
            expect(date.toISOString()).toBe('2024-06-15T00:00:00.000Z');
        });
    });

    describe('formatQBODate', () => {
        class TestQBAction extends QuickBooksBaseAction {
            protected async InternalRunAction(): Promise<{ Success: boolean; ResultCode: string }> {
                return { Success: true, ResultCode: 'SUCCESS' };
            }
        }

        it('should format date for QBO API', () => {
            const action = new TestQBAction();
            const date = new Date('2024-06-15T10:30:00Z');
            expect(action['formatQBODate'](date)).toBe('2024-06-15');
        });
    });
});

describe('Stateless ERP verb dispatchers', () => {
    describe('GetBudgetAction', () => {
        let action: GetBudgetAction;

        beforeEach(() => {
            action = new GetBudgetAction();
            vi.mocked(MJGlobal.Instance.ClassFactory.TryCreateInstance).mockReset();
        });

        it('should have the correct description', () => {
            expect(action.Description).toBe("Retrieves budget entries from the company's ERP for a fiscal year.");
        });

        it('should return PROVIDER_NOT_REGISTERED when no plugin is registered for the ERP', async () => {
            mockRunViewResults([bcRow(CI_PROD, 'BC Production', 'business-central')]);
            vi.mocked(MJGlobal.Instance.ClassFactory.TryCreateInstance).mockReturnValue({
                Resolved: false,
                Instance: null,
            });

            const result = await action['InternalRunAction']({
                Params: [
                    { Name: 'CompanyID', Value: COMPANY_ID, Type: 'Input' },
                    { Name: 'FiscalYear', Value: 2024, Type: 'Input' },
                ],
                ContextUser: TEST_USER,
            });

            expect(result.Success).toBe(false);
            expect(result.ResultCode).toBe('PROVIDER_NOT_REGISTERED');
            expect(result.Message).toBe(
                `No ERP plugin registered for ${ErpPluginKey(ACCOUNTING_VERBS.GetBudget, ERP_INTEGRATION.BusinessCentral)}`
            );
            expect(MJGlobal.Instance.ClassFactory.TryCreateInstance).toHaveBeenCalledWith(
                expect.anything(),
                `${ACCOUNTING_VERBS.GetBudget}:${ERP_INTEGRATION.BusinessCentral}`
            );
        });

        it('should dispatch to the registered plugin under ${verb}:${integrationName}', async () => {
            mockRunViewResults([bcRow(CI_PROD, 'BC Production', 'business-central')]);
            const mockRun = vi.fn().mockResolvedValue({
                Success: true,
                ResultCode: 'SUCCESS',
                Params: [],
            });
            const mockPlugin = { Run: mockRun };
            vi.mocked(MJGlobal.Instance.ClassFactory.TryCreateInstance).mockReturnValue({
                Resolved: true,
                Instance: mockPlugin as never,
            });

            const runParams = {
                Params: [
                    { Name: 'CompanyID', Value: COMPANY_ID, Type: 'Input' },
                    { Name: 'FiscalYear', Value: 2024, Type: 'Input' },
                ],
                ContextUser: TEST_USER,
            };
            const result = await action['InternalRunAction'](runParams);

            expect(MJGlobal.Instance.ClassFactory.TryCreateInstance).toHaveBeenCalledWith(
                expect.anything(),
                `${ACCOUNTING_VERBS.GetBudget}:${ERP_INTEGRATION.BusinessCentral}`
            );
            expect(mockRun).toHaveBeenCalledWith(runParams);
            expect(result.Success).toBe(true);
            expect(result.ResultCode).toBe('SUCCESS');
        });
    });

    describe('GetVendorBillsAction', () => {
        let action: GetVendorBillsAction;

        beforeEach(() => {
            action = new GetVendorBillsAction();
            vi.mocked(MJGlobal.Instance.ClassFactory.TryCreateInstance).mockReset();
        });

        it('should have the correct description', () => {
            expect(action.Description).toBe("Retrieves open or posted vendor bills (AP) from the company's ERP.");
        });

        it('should return PROVIDER_NOT_REGISTERED when no plugin is registered for the ERP', async () => {
            mockRunViewResults([bcRow(CI_PROD, 'BC Production', 'business-central')]);
            vi.mocked(MJGlobal.Instance.ClassFactory.TryCreateInstance).mockReturnValue({
                Resolved: false,
                Instance: null,
            });

            const result = await action['InternalRunAction']({
                Params: [
                    { Name: 'CompanyID', Value: COMPANY_ID, Type: 'Input' },
                ],
                ContextUser: TEST_USER,
            });

            expect(result.Success).toBe(false);
            expect(result.ResultCode).toBe('PROVIDER_NOT_REGISTERED');
            expect(result.Message).toBe(
                `No ERP plugin registered for ${ErpPluginKey(ACCOUNTING_VERBS.GetVendorBills, ERP_INTEGRATION.BusinessCentral)}`
            );
            expect(MJGlobal.Instance.ClassFactory.TryCreateInstance).toHaveBeenCalledWith(
                expect.anything(),
                `${ACCOUNTING_VERBS.GetVendorBills}:${ERP_INTEGRATION.BusinessCentral}`
            );
        });

        it('should dispatch to the registered plugin under ${verb}:${integrationName}', async () => {
            mockRunViewResults([bcRow(CI_PROD, 'BC Production', 'business-central')]);
            const mockRun = vi.fn().mockResolvedValue({
                Success: true,
                ResultCode: 'SUCCESS',
                Params: [],
            });
            const mockPlugin = { Run: mockRun };
            vi.mocked(MJGlobal.Instance.ClassFactory.TryCreateInstance).mockReturnValue({
                Resolved: true,
                Instance: mockPlugin as never,
            });

            const runParams = {
                Params: [
                    { Name: 'CompanyID', Value: COMPANY_ID, Type: 'Input' },
                ],
                ContextUser: TEST_USER,
            };
            const result = await action['InternalRunAction'](runParams);

            expect(MJGlobal.Instance.ClassFactory.TryCreateInstance).toHaveBeenCalledWith(
                expect.anything(),
                `${ACCOUNTING_VERBS.GetVendorBills}:${ERP_INTEGRATION.BusinessCentral}`
            );
            expect(mockRun).toHaveBeenCalledWith(runParams);
            expect(result.Success).toBe(true);
            expect(result.ResultCode).toBe('SUCCESS');
        });
    });
});

