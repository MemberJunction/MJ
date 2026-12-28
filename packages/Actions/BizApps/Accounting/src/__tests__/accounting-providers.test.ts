import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Per-action tests for the Accounting providers (QuickBooks Online and
 * Microsoft Dynamics 365 Business Central).
 *
 * The SDK boundary is each base class's request helper (`makeQBORequest` /
 * `queryQBO` / `makeBCRequest`), spied per test — the same pattern the LMS
 * package uses with `makeLearnWorldsPaginatedRequest`. Base-class helpers
 * (validateJournalEntryBalance, mapAccountType, date formatting) are covered
 * in accounting.test.ts.
 */

vi.mock('@memberjunction/actions', () => ({
  BaseAction: class BaseAction {
    async Run(params: unknown) {
      return (this as { InternalRunAction(p: unknown): Promise<unknown> }).InternalRunAction(params);
    }
  },
  OAuth2Manager: class OAuth2Manager {},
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
        TryCreateInstance: vi.fn(),
      },
    },
  },
}));

vi.mock('@memberjunction/core', () => ({
  UserInfo: class UserInfo {},
  Metadata: vi.fn(),
  LogStatus: vi.fn(),
  LogError: vi.fn(),
  RunView: vi.fn().mockImplementation(() => ({
    RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
  })),
}));

vi.mock('@memberjunction/core-entities', () => ({
  MJCompanyIntegrationEntity: class MJCompanyIntegrationEntity {},
  MJIntegrationEntity: class MJIntegrationEntity {},
  MJCredentialEntity: class MJCredentialEntity {},
}));

// The token endpoint is the SDK boundary for connector-style Business Central auth.
const { getAccessTokenMock } = vi.hoisted(() => ({ getAccessTokenMock: vi.fn() }));
vi.mock('@memberjunction/integration-engine', () => ({
  OAuth2TokenManager: class OAuth2TokenManager {
    GetAccessToken(request: unknown, grant: string): Promise<unknown> {
      return getAccessTokenMock(request, grant);
    }
  },
}));

// Credential reads go through CredentialEngine (#4928); `mockEntityLoads` below drives it.
const { getCredentialMock, credentialConfigMock } = vi.hoisted(() => ({
  getCredentialMock: vi.fn(),
  credentialConfigMock: vi.fn(),
}));
vi.mock('@memberjunction/credentials', () => ({
  CredentialEngine: {
    Instance: {
      Config: (...args: unknown[]) => credentialConfigMock(...args),
      GetCredential: (...args: unknown[]) => getCredentialMock(...args),
    },
  },
}));

vi.mock('@memberjunction/actions-base', () => ({
  ActionParam: class ActionParam {},
}));

import { MJGlobal } from '@memberjunction/global';
import { LogError, Metadata, RunView, UserInfo } from '@memberjunction/core';
import type { ActionParam, ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { CreateQuickBooksJournalEntryAction } from '../providers/quickbooks/actions/create-journal-entry.action';
import { GetQuickBooksAccountBalancesAction } from '../providers/quickbooks/actions/get-account-balances.action';
import { GetQuickBooksGLCodesAction } from '../providers/quickbooks/actions/get-gl-codes.action';
import { GetQuickBooksTransactionsAction } from '../providers/quickbooks/actions/get-transactions.action';
import { GetQuickBooksDimensionsAction } from '../providers/quickbooks/actions/get-dimensions.action';
import { GetBusinessCentralCustomersAction } from '../providers/business-central/actions/get-customers.action';
import { GetBusinessCentralGeneralLedgerEntriesAction } from '../providers/business-central/actions/get-general-ledger-entries.action';
import { GetBusinessCentralGLAccountsAction } from '../providers/business-central/actions/get-gl-accounts.action';
import { GetBusinessCentralSalesInvoicesAction } from '../providers/business-central/actions/get-sales-invoices.action';
import { CreateBusinessCentralJournalEntryAction } from '../providers/business-central/actions/create-journal-entry.action';
import { GetBusinessCentralAccountBalancesAction } from '../providers/business-central/actions/get-account-balances.action';
import { GetBusinessCentralDimensionsAction } from '../providers/business-central/actions/get-dimensions.action';
import { CreateJournalEntryAction } from '../verbs/create-journal-entry.action';
import { GetGLEntriesAction } from '../verbs/get-gl-entries.action';
import { BusinessCentralBaseAction } from '../providers/business-central/business-central-base.action';
import {
  BC_DEFAULT_AUTHORITY_HOST,
  BC_DEFAULT_SCOPE,
  ClearBusinessCentralTokenManagers,
  GetBusinessCentralTokenManager,
  ResolveBusinessCentralConnectorConfig,
} from '../providers/business-central/business-central-connection';
import { ACCOUNTING_VERBS, ERP_INTEGRATION, ErpPluginKey } from '../constants';

const contextUser = { ID: 'user-1', Name: 'Test User', Email: 'test@example.com' } as unknown as UserInfo;

type RunnableAction = { InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> };

function inputs(values: Record<string, unknown>): ActionParam[] {
  return Object.entries(values).map(([Name, Value]) => ({ Name, Value, Type: 'Input' } as ActionParam));
}

async function run(action: object, params: ActionParam[]): Promise<ActionResultSimple> {
  const runParams = { Params: params, ContextUser: contextUser } as unknown as RunActionParams;
  return (action as RunnableAction).InternalRunAction(runParams);
}

async function runWithoutUser(action: object, params: ActionParam[]): Promise<ActionResultSimple> {
  const runParams = { Params: params, ContextUser: undefined } as unknown as RunActionParams;
  return (action as RunnableAction).InternalRunAction(runParams);
}

function outParam(result: ActionResultSimple, name: string): unknown {
  return result.Params?.find((p) => p.Name === name)?.Value;
}

const COMPANY_ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const OTHER_COMPANY_ID = 'aaaaaaaa-0000-4000-8000-000000000002';
const CI_PROD = 'cccccccc-0000-4000-8000-000000000001';
const CI_UAT = 'cccccccc-0000-4000-8000-000000000002';
const CREDENTIAL_ID = 'dddddddd-0000-4000-8000-000000000001';

type Row = Record<string, unknown>;

/** Every `new RunView()` returns a RunView() that resolves to `results`. */
function mockRunViewResults(results: Row[]) {
  const runViewFn = vi.fn().mockResolvedValue({ Success: true, Results: results });
  vi.mocked(RunView).mockImplementation(function (this: unknown) {
    return { RunView: runViewFn };
  } as never);
  return runViewFn;
}

/**
 * `new Metadata().GetEntityObject(entityName).Load(id)` fills the entity from `rows[entityName]`
 * (or returns false when there is no row). Returns the log of loads.
 */
function mockEntityLoads(rows: Record<string, Row | null>) {
  const loads: Array<{ entity: string; id: string }> = [];
  getCredentialMock.mockReset();
  credentialConfigMock.mockReset();
  getCredentialMock.mockImplementation(async (_name: string, options: { credentialId: string }) => {
    loads.push({ entity: 'MJ: Credentials', id: options.credentialId });
    const row = rows['MJ: Credentials'];
    if (!row) {
      throw new Error(`Credential not found: ${options.credentialId}`);
    }
    return { credential: row, values: {}, source: 'database' };
  });
  vi.mocked(Metadata).mockImplementation(function (this: unknown) {
    return {
      GetEntityObject: vi.fn(async (entityName: string) => ({
        async Load(this: Row, id: string) {
          loads.push({ entity: entityName, id });
          const row = rows[entityName];
          if (!row) {
            return false;
          }
          Object.assign(this, row);
          return true;
        },
      })),
    };
  } as never);
  return loads;
}

function connectionRow(id: string, name: string, integration: string, overrides: Row = {}): Row {
  return {
    ID: id,
    Name: name,
    CompanyID: COMPANY_ID,
    IntegrationID: 'int-bc',
    Integration: integration,
    IsActive: true,
    CredentialID: null,
    Configuration: null,
    ...overrides,
  };
}

/** A plugin stand-in that records the params it was run with. */
function recordingPlugin() {
  const runFn = vi.fn(async (runParams: RunActionParams): Promise<ActionResultSimple> => ({
    Success: true,
    ResultCode: 'SUCCESS',
    Params: runParams.Params,
  }));
  vi.mocked(MJGlobal.Instance.ClassFactory.TryCreateInstance).mockReturnValue({
    Resolved: true,
    Instance: { Run: runFn },
  } as never);
  return runFn;
}

function paramsPassedTo(runFn: ReturnType<typeof recordingPlugin>): ActionParam[] {
  return (runFn.mock.calls[0][0] as RunActionParams).Params;
}

const BALANCED_LINES = [
  { accountNumber: '1000', debit: 100 },
  { accountNumber: '2000', credit: 100 },
];

// ─── QuickBooks: CreateQuickBooksJournalEntryAction ─────────────────────────

describe('CreateQuickBooksJournalEntryAction', () => {
  let action: CreateQuickBooksJournalEntryAction;

  beforeEach(() => {
    action = new CreateQuickBooksJournalEntryAction();
  });

  it('should fail with ERROR when no context user is provided', async () => {
    const result = await runWithoutUser(action, inputs({ CompanyID: 'comp-1' }));
    expect(result.Success).toBe(false);
    expect(result.ResultCode).toBe('ERROR');
    expect(result.Message).toBe('Context user is required for QuickBooks API calls');
  });

  it('should fail when Lines is missing', async () => {
    const result = await run(action, inputs({ CompanyID: 'comp-1' }));
    expect(result.Success).toBe(false);
    expect(result.ResultCode).toBe('ERROR');
    expect(result.Message).toBe('Lines parameter is required');
  });

  it('should fail when Lines is malformed JSON', async () => {
    const result = await run(action, inputs({ CompanyID: 'comp-1', Lines: '{not json' }));
    expect(result.Message).toBe('Invalid JSON format for Lines parameter');
  });

  it('should fail when Lines is not an array', async () => {
    const result = await run(action, inputs({ CompanyID: 'comp-1', Lines: { accountId: '1' } }));
    expect(result.Message).toBe('Lines must be an array');
  });

  it('should require at least 2 lines', async () => {
    const result = await run(action, inputs({ CompanyID: 'comp-1', Lines: [{ accountId: '1', debit: 100 }] }));
    expect(result.Message).toBe('Journal entry must have at least 2 lines');
  });

  it('should require accountId or accountNumber on every line', async () => {
    const result = await run(
      action,
      inputs({ CompanyID: 'comp-1', Lines: [{ debit: 100 }, { accountId: '2', credit: 100 }] }),
    );
    expect(result.Message).toBe('Line 1: accountId or accountNumber is required');
  });

  it('should require accountId on QBO even when accountNumber is present', async () => {
    const result = await run(
      action,
      inputs({
        CompanyID: 'comp-1',
        Lines: [
          { accountNumber: '1000', debit: 100 },
          { accountId: '2', credit: 100 },
        ],
      }),
    );
    expect(result.Message).toBe('Line 1: accountId is required for QuickBooks Online');
  });

  it('should require either debit or credit on every line', async () => {
    const result = await run(
      action,
      inputs({ CompanyID: 'comp-1', Lines: [{ accountId: '1' }, { accountId: '2', credit: 100 }] }),
    );
    expect(result.Message).toBe('Line 1: either debit or credit amount is required');
  });

  it('should reject a line carrying both debit and credit', async () => {
    const result = await run(
      action,
      inputs({ CompanyID: 'comp-1', Lines: [{ accountId: '1', debit: 100, credit: 100 }, { accountId: '2', credit: 100 }] }),
    );
    expect(result.Message).toBe('Line 1: cannot have both debit and credit on the same line');
  });

  it('should reject negative amounts', async () => {
    const debit = await run(
      action,
      inputs({ CompanyID: 'comp-1', Lines: [{ accountId: '1', debit: -5 }, { accountId: '2', credit: 100 }] }),
    );
    expect(debit.Message).toBe('Line 1: debit amount cannot be negative');

    const credit = await run(
      action,
      inputs({ CompanyID: 'comp-1', Lines: [{ accountId: '1', debit: 100 }, { accountId: '2', credit: -5 }] }),
    );
    expect(credit.Message).toBe('Line 2: credit amount cannot be negative');
  });

  it('should fail with VALIDATION_ERROR when debits do not equal credits', async () => {
    const result = await run(
      action,
      inputs({ CompanyID: 'comp-1', Lines: [{ accountId: '1', debit: 100 }, { accountId: '2', credit: 50 }] }),
    );
    expect(result.Success).toBe(false);
    expect(result.ResultCode).toBe('VALIDATION_ERROR');
    expect(result.Message).toBe('Journal entry is not balanced. Total debits must equal total credits.');
  });

  it('should POST journalentry with the mapped QBO line items', async () => {
    const spy = vi.spyOn(action as never, 'makeQBORequest').mockResolvedValue({
      JournalEntry: {
        Id: 'je-1',
        DocNumber: 'JE-100',
        TotalAmt: 100,
        MetaData: { CreateTime: '2024-06-15T10:00:00Z' },
      },
    } as never);

    const result = await run(
      action,
      inputs({
        CompanyID: 'comp-1',
        DocNumber: 'JE-100',
        EntryDate: '2024-06-15',
        Lines: [
          { accountId: 'acct-1', debit: 100, description: 'Debit side' },
          { accountId: 'acct-2', credit: 100 },
        ],
      }),
    );

    const [endpoint, method, payload] = spy.mock.calls[0] as unknown as [string, string, Record<string, unknown>];
    expect(endpoint).toBe('journalentry');
    expect(method).toBe('POST');
    expect(payload.DocNumber).toBe('JE-100');
    expect(payload.Line).toEqual([
      {
        DetailType: 'JournalEntryLineDetail',
        Amount: 100,
        Description: 'Debit side',
        JournalEntryLineDetail: { PostingType: 'Debit', AccountRef: { value: 'acct-1' } },
      },
      {
        DetailType: 'JournalEntryLineDetail',
        Amount: 100,
        JournalEntryLineDetail: { PostingType: 'Credit', AccountRef: { value: 'acct-2' } },
      },
    ]);
    expect(result.Success).toBe(true);
    expect(result.ResultCode).toBe('SUCCESS');
    expect(result.Message).toBe('Journal entry JE-100 created successfully');
    expect(outParam(result, 'JournalEntryID')).toBe('je-1');
  });
});

// ─── QuickBooks: GetQuickBooksGLCodesAction ─────────────────────────────────

describe('GetQuickBooksGLCodesAction', () => {
  let action: GetQuickBooksGLCodesAction;

  beforeEach(() => {
    action = new GetQuickBooksGLCodesAction();
  });

  it('should fail with ERROR when no context user is provided', async () => {
    const result = await runWithoutUser(action, inputs({ CompanyID: 'comp-1' }));
    expect(result.Success).toBe(false);
    expect(result.ResultCode).toBe('ERROR');
    expect(result.Message).toBe('Context user is required for QuickBooks API calls');
  });

  it('should build the Account query with the Active filter by default', async () => {
    const spy = vi.spyOn(action as never, 'queryQBO').mockResolvedValue({ QueryResponse: { Account: [] } } as never);

    const result = await run(action, inputs({ CompanyID: 'comp-1' }));

    expect(spy.mock.calls[0][0]).toBe('SELECT * FROM Account WHERE Active = true ORDER BY FullyQualifiedName');
    expect(result.Success).toBe(true);
    expect(result.ResultCode).toBe('SUCCESS');
    expect(result.Message).toBe('Successfully retrieved 0 GL codes from QuickBooks');
    expect(outParam(result, 'TotalCount')).toBe(0);
  });

  it('should add account type and parent filters to the query', async () => {
    const spy = vi.spyOn(action as never, 'queryQBO').mockResolvedValue({ QueryResponse: { Account: [] } } as never);

    await run(
      action,
      inputs({ CompanyID: 'comp-1', IncludeInactive: true, AccountTypes: 'Bank, Expense', ParentAccountID: 'p-1' }),
    );

    expect(spy.mock.calls[0][0]).toBe(
      "SELECT * FROM Account WHERE AccountType IN ('Bank','Expense') AND ParentRef = 'p-1' ORDER BY FullyQualifiedName",
    );
  });
});

// ─── QuickBooks: GetQuickBooksAccountBalancesAction ─────────────────────────

describe('GetQuickBooksAccountBalancesAction', () => {
  let action: GetQuickBooksAccountBalancesAction;

  beforeEach(() => {
    action = new GetQuickBooksAccountBalancesAction();
  });

  it('should fail with ERROR when no context user is provided', async () => {
    const result = await runWithoutUser(action, inputs({ CompanyID: 'comp-1' }));
    expect(result.Success).toBe(false);
    expect(result.ResultCode).toBe('ERROR');
    expect(result.Message).toBe('Context user is required for QuickBooks API calls');
  });

  it('should query account balances and report success', async () => {
    vi.spyOn(action as never, 'queryQBO').mockResolvedValue({ QueryResponse: { Account: [] } } as never);

    const result = await run(action, inputs({ CompanyID: 'comp-1' }));

    expect(result.Success).toBe(true);
    expect(result.ResultCode).toBe('SUCCESS');
    expect(outParam(result, 'TotalAccounts')).toBe(0);
  });
});

// ─── QuickBooks: GetQuickBooksTransactionsAction ────────────────────────────

describe('GetQuickBooksTransactionsAction', () => {
  let action: GetQuickBooksTransactionsAction;

  beforeEach(() => {
    action = new GetQuickBooksTransactionsAction();
  });

  it('should fail with ERROR_NO_CONTEXT_USER when no context user is provided', async () => {
    const result = await runWithoutUser(action, inputs({ CompanyID: 'comp-1' }));
    expect(result.Success).toBe(false);
    expect(result.ResultCode).toBe('ERROR_NO_CONTEXT_USER');
    expect(result.Message).toBe('Context user is required for QuickBooks API calls');
  });

  // #5823
  it('should filter by DocumentNumber, escaping quotes', async () => {
    const spy = vi.spyOn(action as never, 'queryQBO').mockResolvedValue({ QueryResponse: {} } as never);

    await run(action, inputs({ CompanyID: 'comp-1', TransactionType: 'JournalEntry', DocumentNumber: "JE-1'0" }));

    const query = String(spy.mock.calls[0][0]);
    expect(query).toContain("DocNumber = 'JE-1\\'0'");
  });

  it('should not add a DocNumber condition when DocumentNumber is not given', async () => {
    const spy = vi.spyOn(action as never, 'queryQBO').mockResolvedValue({ QueryResponse: {} } as never);

    await run(action, inputs({ CompanyID: 'comp-1', TransactionType: 'JournalEntry' }));

    expect(String(spy.mock.calls[0][0])).not.toContain('DocNumber');
  });

  it('should query transactions and report the retrieved count', async () => {
    vi.spyOn(action as never, 'queryQBO').mockResolvedValue({ QueryResponse: {} } as never);

    const result = await run(action, inputs({ CompanyID: 'comp-1' }));

    expect(result.Success).toBe(true);
    expect(result.ResultCode).toBe('SUCCESS');
    expect(result.Message).toBe('Successfully retrieved 0 transactions');
    expect(outParam(result, 'TotalCount')).toBe(0);
  });
});

// ─── Business Central: GetBusinessCentralCustomersAction ────────────────────

describe('GetBusinessCentralCustomersAction', () => {
  let action: GetBusinessCentralCustomersAction;

  beforeEach(() => {
    action = new GetBusinessCentralCustomersAction();
  });

  it('should fail with ERROR when no context user is provided', async () => {
    const result = await runWithoutUser(action, inputs({ CompanyID: 'comp-1' }));
    expect(result.Success).toBe(false);
    expect(result.ResultCode).toBe('ERROR');
    expect(result.Message).toBe('Context user is required for Business Central API calls');
  });

  it('should GET the customers resource with the not-blocked OData filter', async () => {
    const spy = vi.spyOn(action as never, 'makeBCRequest').mockResolvedValue({ value: [] } as never);

    const result = await run(action, inputs({ CompanyID: 'comp-1' }));

    const endpoint = spy.mock.calls[0][0] as string;
    expect(endpoint).toContain('customers?');
    expect(endpoint).toContain("$filter=blocked eq ' '");
    expect(spy.mock.calls[0][1]).toBe('GET');
    expect(result.Success).toBe(true);
    expect(result.ResultCode).toBe('SUCCESS');
    expect(result.Message).toBe('Successfully retrieved 0 customers from Business Central');
  });

  it('should add search filters to the OData query', async () => {
    const spy = vi.spyOn(action as never, 'makeBCRequest').mockResolvedValue({ value: [] } as never);

    await run(action, inputs({ CompanyID: 'comp-1', SearchText: 'Acme' }));

    const endpoint = spy.mock.calls[0][0] as string;
    expect(endpoint).toContain("contains(displayName,'Acme')");
  });
});

// ─── Business Central: GetBusinessCentralGLEntriesAction ────────────────────

describe('GetBusinessCentralGeneralLedgerEntriesAction', () => {
  let action: GetBusinessCentralGeneralLedgerEntriesAction;

  beforeEach(() => {
    action = new GetBusinessCentralGeneralLedgerEntriesAction();
  });

  it('should fail with ERROR when no context user is provided', async () => {
    const result = await runWithoutUser(action, inputs({ CompanyID: 'comp-1' }));
    expect(result.Success).toBe(false);
    expect(result.ResultCode).toBe('ERROR');
    expect(result.Message).toBe('Context user is required for Business Central API calls');
  });

  it('should filter documentNumber with an escaped OData literal', async () => {
    const spy = vi.spyOn(action as never, 'makeBCRequest').mockResolvedValue({ value: [] } as never);

    await run(action, inputs({ CompanyID: 'comp-1', DocumentNumber: "GJ'01" }));

    expect(decodeURIComponent(String(spy.mock.calls[0][0]))).toContain("documentNumber eq 'GJ''01'");
  });

  it('should GET the generalLedgerEntries resource', async () => {
    const spy = vi.spyOn(action as never, 'makeBCRequest').mockResolvedValue({ value: [] } as never);

    const result = await run(action, inputs({ CompanyID: 'comp-1' }));

    expect(String(spy.mock.calls[0][0])).toContain('generalLedgerEntries');
    expect(result.Success).toBe(true);
    expect(result.Message).toBe('Successfully retrieved 0 general ledger entries from Business Central');
  });

  // Business Central API v2.0 generalLedgerEntry has debitAmount / creditAmount but no amount.
  const bcEntry = (id: string, debitAmount: number, creditAmount: number) => ({
    id,
    entryNumber: 1,
    postingDate: '2026-01-15',
    documentNumber: 'DOC-1',
    documentType: 'Payment',
    accountId: '',
    accountNumber: '1000',
    description: '',
    debitAmount,
    creditAmount,
    lastModifiedDateTime: '2026-01-15T00:00:00Z',
  });

  it('should not select or filter on amount, which Business Central does not have', async () => {
    const spy = vi.spyOn(action as never, 'makeBCRequest').mockResolvedValue({ value: [] } as never);

    await run(action, inputs({ CompanyID: 'comp-1', MinAmount: 10, MaxAmount: 500 }));

    const endpoint = String(spy.mock.calls[0][0]);
    const select = endpoint.match(/\$select=([^&]*)/)?.[1].split(',') ?? [];
    expect(select).toContain('debitAmount');
    expect(select).toContain('creditAmount');
    expect(select).not.toContain('amount');
    expect(endpoint).not.toMatch(/\bamount (ge|le)\b/);
  });

  it('should compute amount as debitAmount - creditAmount', async () => {
    vi.spyOn(action as never, 'makeBCRequest').mockResolvedValue({
      value: [bcEntry('e1', 250, 0), bcEntry('e2', 0, 75.5)],
    } as never);
    const params = inputs({ CompanyID: 'comp-1' });

    const result = await run(action, params);

    expect(result.Success).toBe(true);
    const entries = params.find((p) => p.Name === 'GLEntries')?.Value as { id: string; amount: number }[];
    expect(entries.map((e) => [e.id, e.amount])).toEqual([
      ['e1', 250],
      ['e2', -75.5],
    ]);
    const summary = params.find((p) => p.Name === 'Summary')?.Value as { netAmount: number };
    expect(summary.netAmount).toBeCloseTo(174.5);
  });

  it('should apply MinAmount and MaxAmount to the computed amount, inclusive', async () => {
    vi.spyOn(action as never, 'makeBCRequest').mockResolvedValue({
      value: [bcEntry('debit-600', 600, 0), bcEntry('debit-100', 100, 0), bcEntry('debit-50', 50, 0), bcEntry('credit-100', 0, 100)],
    } as never);
    const params = inputs({ CompanyID: 'comp-1', MinAmount: '50', MaxAmount: 100 });

    await run(action, params);

    const entries = params.find((p) => p.Name === 'GLEntries')?.Value as { id: string }[];
    expect(entries.map((e) => e.id)).toEqual(['debit-100', 'debit-50']);
    expect(params.find((p) => p.Name === 'TotalCount')?.Value).toBe(2);
  });

  it('should ignore blank or non-numeric MinAmount / MaxAmount', async () => {
    vi.spyOn(action as never, 'makeBCRequest').mockResolvedValue({
      value: [bcEntry('e1', 10, 0), bcEntry('e2', 0, 10)],
    } as never);
    const params = inputs({ CompanyID: 'comp-1', MinAmount: '', MaxAmount: 'abc' });

    await run(action, params);

    expect(params.find((p) => p.Name === 'TotalCount')?.Value).toBe(2);
  });

  // #4950: Deduplicate and batch account name lookups against BC API v2.0 `accounts`.
  it('should batch account name lookups once for 20 entries sharing 2 distinct accountIds', async () => {
    const acct1 = '11111111-1111-4111-8111-111111111111';
    const acct2 = '22222222-2222-4222-8222-222222222222';
    const twentyEntries = Array.from({ length: 20 }, (_, idx) => {
      const isFirst = idx % 2 === 0;
      return {
        ...bcEntry(`e-${idx}`, isFirst ? 100 : 0, isFirst ? 0 : 100),
        // Mix uppercase on every fourth entry to verify case-insensitive UUID deduplication
        accountId: idx % 4 === 0 ? acct1.toUpperCase() : isFirst ? acct1 : acct2,
        accountNumber: isFirst ? '1010' : '2010',
      };
    });

    const spy = vi.spyOn(action as never, 'makeBCRequest').mockImplementation((async (endpoint: string) => {
      if (endpoint.startsWith('generalLedgerEntries')) {
        return { value: twentyEntries };
      }
      if (endpoint.startsWith('accounts?')) {
        return {
          value: [
            { id: acct1, displayName: 'Cash' },
            { id: acct2, displayName: 'Accounts Payable' },
          ],
        };
      }
      throw new Error(`Unexpected endpoint: ${endpoint}`);
    }) as never);

    const params = inputs({ CompanyID: 'comp-1' });
    const result = await run(action, params);

    expect(result.Success).toBe(true);
    // 1 call for generalLedgerEntries + 1 batched call for accounts (never 20 per-entry calls)
    expect(spy).toHaveBeenCalledTimes(2);
    const accountCalls = spy.mock.calls.map((c) => String(c[0])).filter((ep) => ep.startsWith('accounts'));
    expect(accountCalls).toHaveLength(1);
    expect(accountCalls[0]).toContain('$select=id,displayName');
    expect(accountCalls[0].toLowerCase()).toContain(`id eq ${acct1}`);
    expect(accountCalls[0].toLowerCase()).toContain(`id eq ${acct2}`);
    expect(accountCalls[0]).not.toContain('generalLedgerAccounts');

    const entries = params.find((p) => p.Name === 'GLEntries')?.Value as Array<{ accountNumber: string; accountName: string }>;
    expect(entries).toHaveLength(20);
    for (let i = 0; i < entries.length; i++) {
      expect(entries[i].accountName).toBe(i % 2 === 0 ? 'Cash' : 'Accounts Payable');
    }
  });

  it('should chunk batched account lookups when distinct accountIds exceed batch size', async () => {
    const ids = Array.from({ length: 25 }, (_, idx) => {
      const hex = (idx + 1).toString(16).padStart(12, '0');
      return `33333333-3333-4333-8333-${hex}`;
    });
    const rawEntries = ids.map((accountId, idx) => ({
      ...bcEntry(`e-${idx}`, 10, 0),
      accountId,
      accountNumber: String(1000 + idx),
    }));

    const spy = vi.spyOn(action as never, 'makeBCRequest').mockImplementation((async (endpoint: string) => {
      if (endpoint.startsWith('generalLedgerEntries')) {
        return { value: rawEntries };
      }
      if (endpoint.startsWith('accounts?')) {
        const matched = ids
          .filter((id) => endpoint.toLowerCase().includes(id))
          .map((id) => ({ id, displayName: `Account ${id.slice(-4)}` }));
        return { value: matched };
      }
      throw new Error(`Unexpected endpoint: ${endpoint}`);
    }) as never);

    const params = inputs({ CompanyID: 'comp-1' });
    const result = await run(action, params);

    expect(result.Success).toBe(true);
    const accountCalls = spy.mock.calls.map((c) => String(c[0])).filter((ep) => ep.startsWith('accounts'));
    expect(accountCalls).toHaveLength(2);
    const entries = params.find((p) => p.Name === 'GLEntries')?.Value as Array<{ accountId: string; accountName: string }>;
    expect(entries).toHaveLength(25);
    expect(entries.every((e) => e.accountName === `Account ${e.accountId.slice(-4)}`)).toBe(true);
  });

  it('should trigger 0 extra requests when entries already include accountName', async () => {
    const spy = vi.spyOn(action as never, 'makeBCRequest').mockResolvedValue({
      value: [
        { ...bcEntry('e1', 100, 0), accountId: '11111111-1111-4111-8111-111111111111', accountNumber: '1010', accountName: 'Cash' },
        { ...bcEntry('e2', 0, 100), accountId: '22222222-2222-4222-8222-222222222222', accountNumber: '2010', accountName: 'AP' },
      ],
    } as never);

    const params = inputs({ CompanyID: 'comp-1' });
    const result = await run(action, params);

    expect(result.Success).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
    const entries = params.find((p) => p.Name === 'GLEntries')?.Value as Array<{ accountName: string }>;
    expect(entries.map((e) => e.accountName)).toEqual(['Cash', 'AP']);
  });

  it('should only resolve accountIds for entries kept after MinAmount/MaxAmount filtering', async () => {
    const keptId = '11111111-1111-4111-8111-111111111111';
    const droppedId = '22222222-2222-4222-8222-222222222222';
    const spy = vi.spyOn(action as never, 'makeBCRequest').mockImplementation((async (endpoint: string) => {
      if (endpoint.startsWith('generalLedgerEntries')) {
        return {
          value: [
            { ...bcEntry('kept', 100, 0), accountId: keptId, accountNumber: '1010' },
            { ...bcEntry('dropped', 900, 0), accountId: droppedId, accountNumber: '9010' },
          ],
        };
      }
      return { value: [{ id: keptId, displayName: 'Cash' }] };
    }) as never);

    const params = inputs({ CompanyID: 'comp-1', MinAmount: 50, MaxAmount: 200 });
    const result = await run(action, params);

    expect(result.Success).toBe(true);
    expect(spy).toHaveBeenCalledTimes(2);
    const accountsEndpoint = String(spy.mock.calls[1][0]);
    expect(accountsEndpoint).toContain('accounts?');
    expect(accountsEndpoint).toContain(keptId);
    expect(accountsEndpoint).not.toContain(droppedId);
    const entries = params.find((p) => p.Name === 'GLEntries')?.Value as Array<{ accountName: string }>;
    expect(entries.map((e) => e.accountName)).toEqual(['Cash']);
  });

  it('should isolate batch lookup failures so other chunks still resolve account names', async () => {
    const ids = Array.from({ length: 22 }, (_, idx) => {
      const hex = (idx + 1).toString(16).padStart(12, '0');
      return `44444444-4444-4444-8444-${hex}`;
    });
    const rawEntries = ids.map((accountId, idx) => ({
      ...bcEntry(`e-${idx}`, 10, 0),
      accountId,
      accountNumber: String(2000 + idx),
    }));

    let accountsCallCount = 0;
    vi.spyOn(action as never, 'makeBCRequest').mockImplementation((async (endpoint: string) => {
      if (endpoint.startsWith('generalLedgerEntries')) {
        return { value: rawEntries };
      }
      accountsCallCount += 1;
      if (accountsCallCount === 1) {
        throw new Error('Transient batch 1 error');
      }
      return {
        value: ids.slice(20).map((id) => ({ id, displayName: `Resolved ${id.slice(-2)}` })),
      };
    }) as never);

    const params = inputs({ CompanyID: 'comp-1' });
    const result = await run(action, params);

    expect(result.Success).toBe(true);
    expect(accountsCallCount).toBe(2);
    const entries = params.find((p) => p.Name === 'GLEntries')?.Value as Array<{ accountNumber: string; accountName: string }>;
    expect(entries.slice(0, 20).every((e) => e.accountName === e.accountNumber)).toBe(true);
    expect(entries.slice(20).map((e) => e.accountName)).toEqual(['Resolved 15', 'Resolved 16']);
  });

  it('should fall back gracefully to accountNumber when account lookup fails without failing the action', async () => {
    const acct1 = '11111111-1111-4111-8111-111111111111';
    const acct2 = '22222222-2222-4222-8222-222222222222';
    const spy = vi.spyOn(action as never, 'makeBCRequest').mockImplementation((async (endpoint: string) => {
      if (endpoint.startsWith('generalLedgerEntries')) {
        return {
          value: [
            { ...bcEntry('e1', 100, 0), accountId: acct1, accountNumber: '1010' },
            { ...bcEntry('e2', 50, 0), accountId: acct1, accountNumber: '1010' },
            { ...bcEntry('e3', 0, 150), accountId: acct2, accountNumber: '2010' },
          ],
        };
      }
      throw new Error('Business Central API error: 429 Too Many Requests');
    }) as never);

    const params = inputs({ CompanyID: 'comp-1' });
    const result = await run(action, params);

    expect(result.Success).toBe(true);
    expect(result.ResultCode).toBe('SUCCESS');
    // Only 1 batched lookup attempted — no per-entry retry fan-out on failure
    expect(spy).toHaveBeenCalledTimes(2);
    const entries = params.find((p) => p.Name === 'GLEntries')?.Value as Array<{ accountName: string }>;
    expect(entries.map((e) => e.accountName)).toEqual(['1010', '1010', '2010']);
  });

  it('should fall back to accountNumber when a specific accountId is missing from the BC accounts response', async () => {
    const acct1 = '11111111-1111-4111-8111-111111111111';
    const missingAcct = '22222222-2222-4222-8222-222222222222';
    vi.spyOn(action as never, 'makeBCRequest').mockImplementation((async (endpoint: string) => {
      if (endpoint.startsWith('generalLedgerEntries')) {
        return {
          value: [
            { ...bcEntry('e1', 100, 0), accountId: acct1, accountNumber: '1010' },
            { ...bcEntry('e2', 0, 100), accountId: missingAcct, accountNumber: '9999' },
          ],
        };
      }
      return { value: [{ id: acct1, displayName: 'Cash' }] };
    }) as never);

    const params = inputs({ CompanyID: 'comp-1' });
    const result = await run(action, params);

    expect(result.Success).toBe(true);
    const entries = params.find((p) => p.Name === 'GLEntries')?.Value as Array<{ accountName: string }>;
    expect(entries.map((e) => e.accountName)).toEqual(['Cash', '9999']);
  });

  it('should skip account name resolution when ResolveAccountNames is false', async () => {
    const acct1 = '11111111-1111-4111-8111-111111111111';
    const spy = vi.spyOn(action as never, 'makeBCRequest').mockResolvedValue({
      value: [
        { ...bcEntry('e1', 100, 0), accountId: acct1, accountNumber: '1010' },
        { ...bcEntry('e2', 0, 100), accountId: acct1, accountNumber: '1010', accountName: 'Already Named' },
      ],
    } as never);

    const params = inputs({ CompanyID: 'comp-1', ResolveAccountNames: false });
    const result = await run(action, params);

    expect(result.Success).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
    const entries = params.find((p) => p.Name === 'GLEntries')?.Value as Array<{ accountName: string }>;
    expect(entries.map((e) => e.accountName)).toEqual(['', 'Already Named']);
  });

  it('should skip account name resolution when ResolveAccountNames is string "false"', async () => {
    const acct1 = '11111111-1111-4111-8111-111111111111';
    const spy = vi.spyOn(action as never, 'makeBCRequest').mockResolvedValue({
      value: [{ ...bcEntry('e1', 100, 0), accountId: acct1, accountNumber: '1010' }],
    } as never);

    const params = inputs({ CompanyID: 'comp-1', ResolveAccountNames: 'false' });
    const result = await run(action, params);

    expect(result.Success).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('should escape non-UUID accountIds safely in the OData accounts filter', async () => {
    const nonUuidId = "acct'1";
    const spy = vi.spyOn(action as never, 'makeBCRequest').mockImplementation((async (endpoint: string) => {
      if (endpoint.startsWith('generalLedgerEntries')) {
        return {
          value: [{ ...bcEntry('e1', 100, 0), accountId: nonUuidId, accountNumber: '1010' }],
        };
      }
      return { value: [{ id: nonUuidId, displayName: 'Quoted Account' }] };
    }) as never);

    const params = inputs({ CompanyID: 'comp-1' });
    const result = await run(action, params);

    expect(result.Success).toBe(true);
    expect(String(spy.mock.calls[1][0])).toContain("id eq 'acct''1'");
    const entries = params.find((p) => p.Name === 'GLEntries')?.Value as Array<{ accountName: string }>;
    expect(entries[0].accountName).toBe('Quoted Account');
  });

  it('should fall back to accountNumber when BC returns a whitespace-only displayName', async () => {
    const acct1 = '11111111-1111-4111-8111-111111111111';
    vi.spyOn(action as never, 'makeBCRequest').mockImplementation((async (endpoint: string) => {
      if (endpoint.startsWith('generalLedgerEntries')) {
        return {
          value: [{ ...bcEntry('e1', 100, 0), accountId: acct1, accountNumber: '1010' }],
        };
      }
      return { value: [{ id: acct1, displayName: '   ' }] };
    }) as never);

    const params = inputs({ CompanyID: 'comp-1' });
    const result = await run(action, params);

    expect(result.Success).toBe(true);
    const entries = params.find((p) => p.Name === 'GLEntries')?.Value as Array<{ accountName: string }>;
    expect(entries[0].accountName).toBe('1010');
  });

  it('should honor code-only ResolveAccountNames=false when dispatched through GetGLEntriesAction', async () => {
    mockRunViewResults([connectionRow(CI_PROD, 'BC Production', 'business-central')]);
    const plugin = new GetBusinessCentralGeneralLedgerEntriesAction();
    const acct1 = '11111111-1111-4111-8111-111111111111';
    const spy = vi.spyOn(plugin as never, 'makeBCRequest').mockResolvedValue({
      value: [{ ...bcEntry('e1', 100, 0), accountId: acct1, accountNumber: '1010' }],
    } as never);
    vi.mocked(MJGlobal.Instance.ClassFactory.TryCreateInstance).mockReturnValue({
      Resolved: true,
      Instance: plugin,
    });

    const dispatcher = new GetGLEntriesAction();
    const params = inputs({ CompanyID: COMPANY_ID, ResolveAccountNames: false });
    const result = await run(dispatcher, params);

    expect(result.Success).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(String(spy.mock.calls[0][0])).toContain('generalLedgerEntries');
    const entries = params.find((p) => p.Name === 'GLEntries')?.Value as Array<{ accountName: string }>;
    expect(entries[0].accountName).toBe('');
  });
});

// ─── Business Central: GetBusinessCentralGLAccountsAction ───────────────────

describe('GetBusinessCentralGLAccountsAction', () => {
  let action: GetBusinessCentralGLAccountsAction;

  beforeEach(() => {
    action = new GetBusinessCentralGLAccountsAction();
  });

  it('should fail with ERROR when no context user is provided', async () => {
    const result = await runWithoutUser(action, inputs({ CompanyID: 'comp-1' }));
    expect(result.Success).toBe(false);
    expect(result.ResultCode).toBe('ERROR');
    expect(result.Message).toBe('Context user is required for Business Central API calls');
  });

  it('should GET the accounts resource', async () => {
    const spy = vi.spyOn(action as never, 'makeBCRequest').mockResolvedValue({ value: [] } as never);

    const result = await run(action, inputs({ CompanyID: 'comp-1' }));

    expect(String(spy.mock.calls[0][0])).toContain('generalLedgerAccounts');
    expect(result.Success).toBe(true);
    expect(result.Message).toBe('Successfully retrieved 0 GL accounts from Business Central');
  });
});

// ─── Business Central: GetBusinessCentralSalesInvoicesAction ────────────────

describe('GetBusinessCentralSalesInvoicesAction', () => {
  let action: GetBusinessCentralSalesInvoicesAction;

  beforeEach(() => {
    action = new GetBusinessCentralSalesInvoicesAction();
  });

  it('should fail with ERROR when no context user is provided', async () => {
    const result = await runWithoutUser(action, inputs({ CompanyID: 'comp-1' }));
    expect(result.Success).toBe(false);
    expect(result.ResultCode).toBe('ERROR');
    expect(result.Message).toBe('Context user is required for Business Central API calls');
  });

  it('should GET the salesInvoices resource', async () => {
    const spy = vi.spyOn(action as never, 'makeBCRequest').mockResolvedValue({ value: [] } as never);

    const result = await run(action, inputs({ CompanyID: 'comp-1' }));

    expect(String(spy.mock.calls[0][0])).toContain('salesInvoices');
    expect(result.Success).toBe(true);
    expect(result.Message).toBe('Successfully retrieved 0 sales invoices from Business Central');
  });
});

// ─── Verb dispatcher: CreateJournalEntry ────────────────────────────────────

describe('CreateJournalEntry dispatcher', () => {
  let action: CreateJournalEntryAction;

  beforeEach(() => {
    action = new CreateJournalEntryAction();
    vi.mocked(MJGlobal.Instance.ClassFactory.TryCreateInstance).mockReset();
  });

  it('should return PROVIDER_NOT_REGISTERED when no plugin is registered for the ERP', async () => {
    vi.spyOn(action as never, 'resolveCompanyAccountingIntegration').mockResolvedValue({
      Name: 'NetSuite',
      CompanyIntegrationID: 'ci-1',
      CompanyID: 'comp-1',
      IntegrationID: 'int-1',
    } as never);
    vi.mocked(MJGlobal.Instance.ClassFactory.TryCreateInstance).mockReturnValue({
      Resolved: false,
      Instance: null,
      Reason: 'not registered',
    });

    const result = await run(
      action,
      inputs({
        CompanyID: 'comp-1',
        Lines: [
          { accountId: '1', debit: 100 },
          { accountId: '2', credit: 100 },
        ],
      }),
    );

    expect(result.Success).toBe(false);
    expect(result.ResultCode).toBe('PROVIDER_NOT_REGISTERED');
    expect(result.Message).toContain(
      ErpPluginKey(ACCOUNTING_VERBS.CreateJournalEntry, 'NetSuite'),
    );
  });

  it('should POST journalentry on the QBO plugin when the integration is QuickBooks Online', async () => {
    vi.spyOn(action as never, 'resolveCompanyAccountingIntegration').mockResolvedValue({
      Name: ERP_INTEGRATION.QuickBooksOnline,
      CompanyIntegrationID: 'ci-1',
      CompanyID: 'comp-1',
      IntegrationID: 'int-1',
    } as never);

    const plugin = new CreateQuickBooksJournalEntryAction();
    const spy = vi.spyOn(plugin as never, 'makeQBORequest').mockResolvedValue({
      JournalEntry: {
        Id: 'je-1',
        DocNumber: 'JE-100',
        TotalAmt: 100,
        MetaData: { CreateTime: '2024-06-15T10:00:00Z' },
      },
    } as never);
    vi.mocked(MJGlobal.Instance.ClassFactory.TryCreateInstance).mockReturnValue({
      Resolved: true,
      Instance: plugin,
    });

    const result = await run(
      action,
      inputs({
        CompanyID: 'comp-1',
        DocNumber: 'JE-100',
        EntryDate: '2024-06-15',
        Lines: [
          { accountId: 'acct-1', debit: 100, description: 'Debit side' },
          { accountId: 'acct-2', credit: 100 },
        ],
      }),
    );

    expect(MJGlobal.Instance.ClassFactory.TryCreateInstance).toHaveBeenCalledWith(
      expect.anything(),
      ErpPluginKey(ACCOUNTING_VERBS.CreateJournalEntry, ERP_INTEGRATION.QuickBooksOnline),
    );
    const [endpoint, method] = spy.mock.calls[0] as unknown as [string, string];
    expect(endpoint).toBe('journalentry');
    expect(method).toBe('POST');
    expect(result.Success).toBe(true);
    expect(outParam(result, 'JournalEntryID')).toBe('je-1');
  });

  it('should dispatch a business-central connection to the canonical Business Central plugin key', async () => {
    mockRunViewResults([connectionRow(CI_PROD, 'BC Production', 'business-central')]);
    const runFn = recordingPlugin();

    const result = await run(action, inputs({ CompanyID: COMPANY_ID, Lines: BALANCED_LINES }));

    expect(result.Success).toBe(true);
    expect(MJGlobal.Instance.ClassFactory.TryCreateInstance).toHaveBeenCalledWith(
      expect.anything(),
      'CreateJournalEntry:Microsoft Dynamics 365 Business Central',
    );
    expect(runFn).toHaveBeenCalledTimes(1);
  });

  it('should add the resolved CompanyIntegrationID to the params the plugin receives', async () => {
    mockRunViewResults([connectionRow(CI_PROD, 'BC Production', 'business-central')]);
    const runFn = recordingPlugin();

    await run(action, inputs({ CompanyID: COMPANY_ID, Lines: BALANCED_LINES }));

    const passed = paramsPassedTo(runFn);
    expect(passed.filter((p) => p.Name === 'CompanyIntegrationID')).toEqual([
      { Name: 'CompanyIntegrationID', Type: 'Input', Value: CI_PROD },
    ]);
  });

  it('should fill in a blank CompanyIntegrationID param with the resolved connection', async () => {
    mockRunViewResults([connectionRow(CI_PROD, 'BC Production', 'business-central')]);
    const runFn = recordingPlugin();

    await run(action, inputs({ CompanyID: COMPANY_ID, CompanyIntegrationID: null, Lines: BALANCED_LINES }));

    const passed = paramsPassedTo(runFn).filter((p) => p.Name === 'CompanyIntegrationID');
    expect(passed).toHaveLength(1);
    expect(passed[0].Value).toBe(CI_PROD);
  });

  it('should honor an explicit CompanyIntegrationID and skip the ambiguity search', async () => {
    const runViewFn = mockRunViewResults([
      connectionRow(CI_PROD, 'BC Production', 'business-central'),
      connectionRow(CI_UAT, 'BC UAT', 'business-central'),
    ]);
    const loads = mockEntityLoads({ 'MJ: Company Integrations': connectionRow(CI_UAT, 'BC UAT', 'business-central') });
    const runFn = recordingPlugin();

    const result = await run(action, inputs({ CompanyID: COMPANY_ID, CompanyIntegrationID: CI_UAT, Lines: BALANCED_LINES }));

    expect(result.Success).toBe(true);
    expect(runViewFn).not.toHaveBeenCalled();
    expect(loads).toEqual([{ entity: 'MJ: Company Integrations', id: CI_UAT }]);
    expect(MJGlobal.Instance.ClassFactory.TryCreateInstance).toHaveBeenCalledWith(
      expect.anything(),
      ErpPluginKey(ACCOUNTING_VERBS.CreateJournalEntry, ERP_INTEGRATION.BusinessCentral),
    );
    const passed = paramsPassedTo(runFn).filter((p) => p.Name === 'CompanyIntegrationID');
    expect(passed).toHaveLength(1);
    expect(passed[0].Value).toBe(CI_UAT);
  });

  it('should refuse an explicit CompanyIntegrationID that belongs to another company', async () => {
    mockEntityLoads({
      'MJ: Company Integrations': connectionRow(CI_UAT, 'BC UAT', 'business-central', { CompanyID: OTHER_COMPANY_ID }),
    });

    const result = await run(action, inputs({ CompanyID: COMPANY_ID, CompanyIntegrationID: CI_UAT, Lines: BALANCED_LINES }));

    expect(result.Success).toBe(false);
    expect(result.ResultCode).toBe('COMPANY_INTEGRATION_WRONG_COMPANY');
    expect(result.Message).toContain(`does not belong to company ${COMPANY_ID}`);
    expect(MJGlobal.Instance.ClassFactory.TryCreateInstance).not.toHaveBeenCalled();
  });

  it('should refuse an inactive explicit CompanyIntegrationID', async () => {
    mockEntityLoads({
      'MJ: Company Integrations': connectionRow(CI_UAT, 'BC UAT', 'business-central', { IsActive: false }),
    });

    const result = await run(action, inputs({ CompanyID: COMPANY_ID, CompanyIntegrationID: CI_UAT, Lines: BALANCED_LINES }));

    expect(result.Success).toBe(false);
    expect(result.ResultCode).toBe('COMPANY_INTEGRATION_INACTIVE');
    expect(MJGlobal.Instance.ClassFactory.TryCreateInstance).not.toHaveBeenCalled();
  });

  it('should refuse an explicit CompanyIntegrationID that is not an accounting connection', async () => {
    mockEntityLoads({ 'MJ: Company Integrations': connectionRow(CI_UAT, 'CRM', 'HubSpot') });

    const result = await run(action, inputs({ CompanyID: COMPANY_ID, CompanyIntegrationID: CI_UAT, Lines: BALANCED_LINES }));

    expect(result.Success).toBe(false);
    expect(result.ResultCode).toBe('NOT_ACCOUNTING_INTEGRATION');
    expect(MJGlobal.Instance.ClassFactory.TryCreateInstance).not.toHaveBeenCalled();
  });

  it('should refuse an explicit CompanyIntegrationID that does not exist', async () => {
    mockEntityLoads({ 'MJ: Company Integrations': null });

    const result = await run(action, inputs({ CompanyID: COMPANY_ID, CompanyIntegrationID: CI_UAT, Lines: BALANCED_LINES }));

    expect(result.Success).toBe(false);
    expect(result.ResultCode).toBe('COMPANY_INTEGRATION_NOT_FOUND');
  });

  it('should refuse an ambiguous plain lookup and name the connections', async () => {
    mockRunViewResults([
      connectionRow(CI_PROD, 'BC Production', 'business-central'),
      connectionRow(CI_UAT, 'BC UAT', 'business-central'),
    ]);

    const result = await run(action, inputs({ CompanyID: COMPANY_ID, Lines: BALANCED_LINES }));

    expect(result.Success).toBe(false);
    expect(result.ResultCode).toBe('AMBIGUOUS_ACCOUNTING_INTEGRATION');
    expect(result.Message).toContain(CI_PROD);
    expect(result.Message).toContain(CI_UAT);
    expect(MJGlobal.Instance.ClassFactory.TryCreateInstance).not.toHaveBeenCalled();
  });

  it('should make the Business Central plugin post through the connection the dispatcher chose', async () => {
    // One search (the dispatcher's); the plugin then loads that exact row by ID.
    const runViewFn = mockRunViewResults([connectionRow(CI_UAT, 'BC UAT', 'business-central')]);
    const loads = mockEntityLoads({ 'MJ: Company Integrations': connectionRow(CI_UAT, 'BC UAT', 'business-central') });
    const plugin = new CreateBusinessCentralJournalEntryAction();
    vi.spyOn(plugin as never, 'resolveBCConnection').mockResolvedValue({
      AccessToken: 'token',
      TenantId: 'tenant',
      Environment: 'AIDP_Next_UAT',
      CompanyId: 'bc-company',
    } as never);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((async (url: string | URL | Request) => {
      const target = String(url);
      if (target.endsWith('/journals')) {
        return new Response(JSON.stringify({ value: [{ id: 'j-1', code: 'GENERAL', balancingAccountNumber: null }] }));
      }
      if (target.endsWith('/journalLines')) {
        return new Response(JSON.stringify({ id: 'line-1', documentNumber: 'JE-1' }));
      }
      return new Response(null, { status: 204 });
    }) as never);
    vi.mocked(MJGlobal.Instance.ClassFactory.TryCreateInstance).mockReturnValue({ Resolved: true, Instance: plugin });

    const result = await run(action, inputs({ CompanyID: COMPANY_ID, Lines: BALANCED_LINES }));

    expect(result.Success).toBe(true);
    expect(runViewFn).toHaveBeenCalledTimes(1);
    expect(loads).toEqual([{ entity: 'MJ: Company Integrations', id: CI_UAT }]);
    expect(String(fetchSpy.mock.calls[0][0])).toBe(
      'https://api.businesscentral.dynamics.com/v2.0/tenant/AIDP_Next_UAT/api/v2.0/companies(bc-company)/journals',
    );
  });
});

// ─── Business Central: CreateJournalEntry ───────────────────────────────────

describe('CreateBusinessCentralJournalEntryAction', () => {
  let action: CreateBusinessCentralJournalEntryAction;

  beforeEach(() => {
    action = new CreateBusinessCentralJournalEntryAction();
  });

  it('should fail with VALIDATION_ERROR when the entry is unbalanced', async () => {
    const spy = vi.spyOn(action as never, 'makeBCRequest');

    const result = await run(
      action,
      inputs({
        CompanyID: 'comp-1',
        Lines: [
          { accountNumber: '1000', debit: 100 },
          { accountNumber: '2000', credit: 50 },
        ],
      }),
    );

    expect(result.Success).toBe(false);
    expect(result.ResultCode).toBe('VALIDATION_ERROR');
    expect(spy).not.toHaveBeenCalled();
  });

  it('should POST journalLines then Microsoft.NAV.post for a balanced entry', async () => {
    const spy = vi.spyOn(action as never, 'makeBCRequest').mockImplementation((async (endpoint: string) => {
      if (endpoint === 'journals') {
        return { value: [{ id: 'j-1', code: 'GENERAL', balancingAccountNumber: null }] };
      }
      if (String(endpoint).includes('journalLines')) {
        return { id: 'line-1', documentNumber: 'JE-9' };
      }
      return undefined;
    }) as never);

    const result = await run(
      action,
      inputs({
        CompanyID: 'comp-1',
        DocNumber: 'JE-9',
        EntryDate: '2024-06-15',
        Lines: [
          { accountNumber: '1000', debit: 100, description: 'Debit side' },
          { accountNumber: '2000', credit: 100 },
        ],
      }),
    );

    expect(spy.mock.calls.map((c) => [c[0], c[1]])).toEqual([
      ['journals', 'GET'],
      ['journals(j-1)/journalLines', 'POST'],
      ['journals(j-1)/journalLines', 'POST'],
      ['journals(j-1)/Microsoft.NAV.post', 'POST'],
    ]);
    const firstLine = spy.mock.calls[1][2] as Record<string, unknown>;
    expect(firstLine.accountNumber).toBe('1000');
    expect(firstLine.amount).toBe(100);
    const secondLine = spy.mock.calls[2][2] as Record<string, unknown>;
    expect(secondLine.accountNumber).toBe('2000');
    expect(secondLine.amount).toBe(-100);
    expect(result.Success).toBe(true);
    expect(result.ResultCode).toBe('SUCCESS');
    expect(outParam(result, 'JournalEntryID')).toBe('j-1');
    expect(outParam(result, 'DocNumber')).toBe('JE-9');
    expect(outParam(result, 'TotalAmount')).toBe(100);
  });

  it('should DELETE lines created in this call if a later POST fails', async () => {
    let linePosts = 0;
    const spy = vi.spyOn(action as never, 'makeBCRequest').mockImplementation((async (endpoint: string, method: string) => {
      if (endpoint === 'journals') {
        return { value: [{ id: 'j-1', code: 'GENERAL', balancingAccountNumber: null }] };
      }
      if (String(endpoint).includes('journalLines') && method === 'POST') {
        linePosts += 1;
        if (linePosts >= 2) {
          throw new Error('line 2 failed');
        }
        return { id: `line-${linePosts}`, documentNumber: 'JE-9' };
      }
      if (String(endpoint).startsWith('journalLines(') && method === 'DELETE') {
        return undefined;
      }
      throw new Error(`unexpected ${method} ${endpoint}`);
    }) as never);

    const result = await run(
      action,
      inputs({
        CompanyID: 'comp-1',
        Lines: [
          { accountNumber: '1000', debit: 100 },
          { accountNumber: '2000', credit: 100 },
        ],
      }),
    );

    expect(result.Success).toBe(false);
    expect(result.Message).toBe('line 2 failed');
    expect(spy.mock.calls.map((c) => [c[1], c[0]])).toEqual([
      ['GET', 'journals'],
      ['POST', 'journals(j-1)/journalLines'],
      ['POST', 'journals(j-1)/journalLines'],
      ['DELETE', 'journalLines(line-1)'],
    ]);
  });

  it('should error when JournalCode matches nothing', async () => {
    vi.spyOn(action as never, 'makeBCRequest').mockResolvedValue({
      value: [{ id: 'j-1', code: 'GENERAL', balancingAccountNumber: null }],
    } as never);

    const result = await run(action, inputs({
      CompanyID: 'comp-1',
      JournalCode: 'GENERAL2',
      Lines: [
        { accountNumber: '1000', debit: 100 },
        { accountNumber: '2000', credit: 100 },
      ],
    }));

    expect(result.Success).toBe(false);
    expect(result.Message).toContain("JournalCode 'GENERAL2' does not exist");
  });

  it('should refuse a journal that has a balancing account', async () => {
    vi.spyOn(action as never, 'makeBCRequest').mockResolvedValue({
      value: [{ id: 'j-1', code: 'CASH', balancingAccountNumber: '1010' }],
    } as never);

    const result = await run(action, inputs({
      CompanyID: 'comp-1',
      Lines: [
        { accountNumber: '1000', debit: 100 },
        { accountNumber: '2000', credit: 100 },
      ],
    }));

    expect(result.Success).toBe(false);
    expect(result.Message).toMatch(/balancing account/i);
  });

  it('should send accountNumber and omit accountId when both are present', async () => {
    const spy = vi.spyOn(action as never, 'makeBCRequest').mockImplementation((async (endpoint: string) => {
      if (endpoint === 'journals') {
        return { value: [{ id: 'j-1', code: 'GENERAL', balancingAccountNumber: null }] };
      }
      return { id: 'line-1' };
    }) as never);

    await run(action, inputs({
      CompanyID: 'comp-1',
      Lines: [
        { accountNumber: '1000', accountId: 'stale-guid', debit: 100 },
        { accountNumber: '2000', credit: 100 },
      ],
    }));

    const firstLine = spy.mock.calls[1][2] as Record<string, unknown>;
    expect(firstLine.accountNumber).toBe('1000');
    expect(firstLine.accountId).toBeUndefined();
  });
});

// ─── Business Central: GetAccountBalances ───────────────────────────────────

describe('GetBusinessCentralAccountBalancesAction', () => {
  let action: GetBusinessCentralAccountBalancesAction;

  beforeEach(() => {
    action = new GetBusinessCentralAccountBalancesAction();
  });

  it('should map account number to accountCode', async () => {
    vi.spyOn(action as never, 'makeBCRequest').mockResolvedValue({
      value: [
        {
          id: 'a-1',
          number: '1010',
          displayName: 'Cash',
          balance: 250,
          category: 'Assets',
          accountType: 'Posting',
          blocked: false,
        },
      ],
    } as never);

    const result = await run(action, inputs({ CompanyID: 'comp-1', AsOfDate: '2024-06-15' }));

    expect(result.Success).toBe(true);
    const balances = outParam(result, 'AccountBalances') as Array<{ accountCode: string; accountName: string }>;
    expect(balances).toHaveLength(1);
    expect(balances[0].accountCode).toBe('1010');
    expect(balances[0].accountName).toBe('Cash');
  });
});

// ─── Business Central: GetDimensions ────────────────────────────────────────

describe('GetBusinessCentralDimensionsAction', () => {
  let action: GetBusinessCentralDimensionsAction;

  beforeEach(() => {
    action = new GetBusinessCentralDimensionsAction();
  });

  it('should map dimensions and their values', async () => {
    const spy = vi.spyOn(action as never, 'makeBCRequest').mockImplementation((async (endpoint: string) => {
      if (endpoint === 'dimensions') {
        return { value: [{ id: 'd1', code: 'AREA', displayName: 'Area' }] };
      }
      if (endpoint === 'dimensionValues') {
        return { value: [{ id: 'v1', code: 'EAST', displayName: 'East', dimensionId: 'd1' }] };
      }
      return { value: [] };
    }) as never);

    const result = await run(action, inputs({ CompanyID: 'comp-1' }));

    expect(spy.mock.calls.map((c) => c[0])).toEqual(['dimensions', 'dimensionValues']);
    expect(result.Success).toBe(true);
    expect(outParam(result, 'Dimensions')).toEqual([
      {
        code: 'AREA',
        displayName: 'Area',
        values: [{ code: 'EAST', displayName: 'East' }],
      },
    ]);
  });
});

// ─── QuickBooks: GetDimensions ──────────────────────────────────────────────

describe('GetQuickBooksDimensionsAction', () => {
  it('should map Class and Department queries as two dimensions', async () => {
    const action = new GetQuickBooksDimensionsAction();
    vi.spyOn(action as never, 'queryQBO').mockImplementation((async (query: string) => {
      if (String(query).includes('Class')) {
        return { QueryResponse: { Class: [{ Id: 'c1', Name: 'Sales', FullyQualifiedName: 'Sales' }] } };
      }
      return { QueryResponse: { Department: [{ Id: 'd1', Name: 'Ops', FullyQualifiedName: 'Ops' }] } };
    }) as never);

    const result = await run(action, inputs({ CompanyID: 'comp-1' }));

    expect(result.Success).toBe(true);
    expect(outParam(result, 'Dimensions')).toEqual([
      { code: 'Class', displayName: 'Class', values: [{ code: 'Sales', displayName: 'Sales' }] },
      { code: 'Department', displayName: 'Department', values: [{ code: 'Ops', displayName: 'Ops' }] },
    ]);
  });
});

// ─── Business Central: connection resolution ────────────────────────────────

class TestBusinessCentralAction extends BusinessCentralBaseAction {
  public get Description(): string {
    return 'test';
  }

  protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
    this.params = params.Params;
    return { Success: true, ResultCode: 'SUCCESS', Params: params.Params };
  }
}

const CONNECTOR_COLUMNS = {
  ID: CI_UAT,
  ClientID: 'col-client',
  ClientSecret: 'col-secret',
  APIKey: 'col-tenant',
  ExternalSystemID: 'col-company',
};

describe('ResolveBusinessCentralConnectorConfig', () => {
  it('should let the Credential override the Configuration, and the Configuration override the columns', () => {
    const config = ResolveBusinessCentralConnectorConfig(
      CONNECTOR_COLUMNS,
      { TenantId: 'cfg-tenant', Environment: 'cfg-env', ClientId: 'cfg-client' },
      { TenantId: 'cred-tenant', ClientSecret: 'cred-secret' },
    );

    expect(config).toEqual({
      ClientId: 'cfg-client',
      ClientSecret: 'cred-secret',
      TenantId: 'cred-tenant',
      CompanyId: 'col-company',
      Environment: 'cfg-env',
      AuthorityHost: BC_DEFAULT_AUTHORITY_HOST,
      Scope: BC_DEFAULT_SCOPE,
    });
  });

  it('should fall back to ClientID, ClientSecret, APIKey and ExternalSystemID', () => {
    const config = ResolveBusinessCentralConnectorConfig(CONNECTOR_COLUMNS, { environmentName: 'production' }, {});

    expect(config.ClientId).toBe('col-client');
    expect(config.ClientSecret).toBe('col-secret');
    expect(config.TenantId).toBe('col-tenant');
    expect(config.CompanyId).toBe('col-company');
    expect(config.Environment).toBe('production');
  });

  it('should read the connector key spellings', () => {
    const config = ResolveBusinessCentralConnectorConfig(
      { ID: CI_UAT, ClientID: null, ClientSecret: null, APIKey: null, ExternalSystemID: 'company' },
      { tenant_id: 'tenant', EnvironmentName: 'env' },
      { azureClientId: 'client', azureClientSecret: 'secret', AuthorityHost: 'https://login.microsoftonline.us/', Scope: 'custom/.default' },
    );

    expect(config).toEqual({
      ClientId: 'client',
      ClientSecret: 'secret',
      TenantId: 'tenant',
      CompanyId: 'company',
      Environment: 'env',
      AuthorityHost: 'https://login.microsoftonline.us',
      Scope: 'custom/.default',
    });
  });

  // #5824: connections sharing one Credential each post to their own company.
  it('should take the company from ExternalSystemID, never from a shared Credential or the Configuration', () => {
    const sharedCredential = { ClientId: 'client', ClientSecret: 'secret', TenantId: 'tenant', CompanyId: 'credential-company' };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const prod = ResolveBusinessCentralConnectorConfig(
      { ...CONNECTOR_COLUMNS, ID: CI_PROD, ExternalSystemID: 'prod-company' },
      { environmentName: 'production', companyId: 'cfg-company' },
      sharedCredential,
    );
    const uat = ResolveBusinessCentralConnectorConfig(
      { ...CONNECTOR_COLUMNS, ID: CI_UAT, ExternalSystemID: 'uat-company' },
      { environmentName: 'uat' },
      sharedCredential,
    );

    expect(prod.CompanyId).toBe('prod-company');
    expect(uat.CompanyId).toBe('uat-company');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('credential-company'));
    warn.mockRestore();
  });

  // #4928: the client secret is posted to the authority host.
  it('should ignore an AuthorityHost in the Configuration', () => {
    const config = ResolveBusinessCentralConnectorConfig(
      CONNECTOR_COLUMNS,
      { environmentName: 'production', AuthorityHost: 'https://attacker.example.com' },
      {},
    );
    expect(config.AuthorityHost).toBe(BC_DEFAULT_AUTHORITY_HOST);
  });

  it('should refuse a Credential AuthorityHost outside the Entra ID allow list', () => {
    for (const host of ['https://login.example.com', 'http://login.microsoftonline.com', 'https://login.microsoftonline.com.evil.test', 'https://login.microsoftonline.com/x']) {
      expect(() => ResolveBusinessCentralConnectorConfig(CONNECTOR_COLUMNS, { environmentName: 'production' }, { AuthorityHost: host }))
        .toThrow(/not an allowed Microsoft Entra ID host/);
    }
  });

  it('should error when the environment is missing, never defaulting it', () => {
    expect(() => ResolveBusinessCentralConnectorConfig(CONNECTOR_COLUMNS, { tenantId: 'tenant' }, {}))
      .toThrow(`Business Central environment is not configured for CompanyIntegration ${CI_UAT}`);
  });

  it('should error when the company is missing', () => {
    expect(() => ResolveBusinessCentralConnectorConfig(
      { ...CONNECTOR_COLUMNS, ExternalSystemID: null },
      { environmentName: 'production' },
      {},
    )).toThrow(`CompanyIntegration ${CI_UAT} has no Business Central company. Set the connection's ExternalSystemID`);
  });
});

describe('BusinessCentralBaseAction connection resolution', () => {
  let action: TestBusinessCentralAction;

  beforeEach(() => {
    action = new TestBusinessCentralAction();
    ClearBusinessCentralTokenManagers();
    getAccessTokenMock.mockReset();
    getAccessTokenMock.mockResolvedValue({ AccessToken: 'minted-token', TokenType: 'Bearer', ExpiresAt: Date.now() + 3_600_000 });
    vi.mocked(LogError).mockClear();
  });

  function connectorRow(overrides: Row = {}): Row {
    return connectionRow(CI_UAT, 'BC UAT', 'business-central', {
      CredentialID: CREDENTIAL_ID,
      ExternalSystemID: 'bc-company',
      Configuration: JSON.stringify({ tenantId: 'cfg-tenant', environmentName: 'AIDP_Next_UAT' }),
      ...overrides,
    });
  }

  function credentialRow(values: unknown, overrides: Row = {}): Row {
    return { ID: CREDENTIAL_ID, IsActive: true, Values: typeof values === 'string' ? values : JSON.stringify(values), ...overrides };
  }

  it('should mint a client-credentials token from the Credential for a connector connection', async () => {
    const loads = mockEntityLoads({
      'MJ: Credentials': credentialRow({ TenantId: 'cred-tenant', ClientId: 'client', ClientSecret: 'secret' }),
    });

    const connection = await action['resolveBCConnection'](connectorRow() as never, COMPANY_ID, contextUser);

    expect(loads).toEqual([{ entity: 'MJ: Credentials', id: CREDENTIAL_ID }]);
    expect(getAccessTokenMock).toHaveBeenCalledWith(
      {
        TokenURL: 'https://login.microsoftonline.com/cred-tenant/oauth2/v2.0/token',
        ClientId: 'client',
        ClientSecret: 'secret',
        Scopes: BC_DEFAULT_SCOPE,
      },
      'client_credentials',
    );
    expect(connection).toEqual({
      AccessToken: 'minted-token',
      TenantId: 'cred-tenant',
      Environment: 'AIDP_Next_UAT',
      CompanyId: 'bc-company',
    });
  });

  it('should call the connector connection\'s tenant, environment and company with the minted token', async () => {
    mockEntityLoads({
      'MJ: Company Integrations': connectorRow(),
      'MJ: Credentials': credentialRow({ ClientId: 'client', ClientSecret: 'secret' }),
    });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ value: [] })));
    await action['InternalRunAction']({ Params: inputs({ CompanyID: COMPANY_ID, CompanyIntegrationID: CI_UAT }), ContextUser: contextUser } as never);

    await action['makeBCRequest']('journals', 'GET', undefined, contextUser);

    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.businesscentral.dynamics.com/v2.0/cfg-tenant/AIDP_Next_UAT/api/v2.0/companies(bc-company)/journals');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer minted-token');
  });

  it('should treat a Configuration with a tenant or environment as a connector connection even without a Credential', async () => {
    const loads = mockEntityLoads({});
    const row = connectorRow({ CredentialID: null, ClientID: 'col-client', ClientSecret: 'col-secret' });

    const connection = await action['resolveBCConnection'](row as never, COMPANY_ID, contextUser);

    expect(loads).toEqual([]);
    expect(getAccessTokenMock).toHaveBeenCalledTimes(1);
    expect(connection.TenantId).toBe('cfg-tenant');
    expect(connection.AccessToken).toBe('minted-token');
  });

  it('should error clearly when a connector connection has no environment', async () => {
    mockEntityLoads({ 'MJ: Credentials': credentialRow({ ClientId: 'client', ClientSecret: 'secret' }) });
    const row = connectorRow({ Configuration: JSON.stringify({ tenantId: 'cfg-tenant' }) });

    await expect(action['resolveBCConnection'](row as never, COMPANY_ID, contextUser))
      .rejects.toThrow(/Business Central environment is not configured/);
    expect(getAccessTokenMock).not.toHaveBeenCalled();
  });

  it('should refuse an inactive Credential', async () => {
    mockEntityLoads({ 'MJ: Credentials': credentialRow({ ClientId: 'client' }, { IsActive: false }) });

    await expect(action['resolveBCConnection'](connectorRow() as never, COMPANY_ID, contextUser))
      .rejects.toThrow(`Credential ${CREDENTIAL_ID} for CompanyIntegration ${CI_UAT} is not active.`);
  });

  it('should refuse Credential Values that are not a JSON object', async () => {
    mockEntityLoads({ 'MJ: Credentials': credentialRow('{not json') });
    await expect(action['resolveBCConnection'](connectorRow() as never, COMPANY_ID, contextUser))
      .rejects.toThrow(`Values of Credential ${CREDENTIAL_ID} is not valid JSON`);

    mockEntityLoads({ 'MJ: Credentials': credentialRow(['a', 'b']) });
    await expect(action['resolveBCConnection'](connectorRow() as never, COMPANY_ID, contextUser))
      .rejects.toThrow(`Values of Credential ${CREDENTIAL_ID} must be a JSON object.`);
  });

  it('should not repeat the JSON parser\'s message, which can quote part of a secret', async () => {
    mockEntityLoads({ 'MJ: Credentials': credentialRow('{"ClientSecret": s3cr3tVALUE}') });

    const error = await action['resolveBCConnection'](connectorRow() as never, COMPANY_ID, contextUser).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(`Values of Credential ${CREDENTIAL_ID} is not valid JSON.`);
    expect((error as Error).message).not.toContain('s3cr3t');
  });

  // #4928: through CredentialEngine, so the read is audited and stamps LastUsedAt.
  it('should read the Credential through CredentialEngine on the provider the request was run with', async () => {
    mockEntityLoads({ 'MJ: Credentials': credentialRow({ ClientId: 'client', ClientSecret: 'secret' }) });
    const provider = { GetEntityObject: vi.fn() };

    await action.Run({ Params: [], ContextUser: contextUser, Provider: provider } as never);
    await action['resolveBCConnection'](connectorRow() as never, COMPANY_ID, contextUser);

    expect(credentialConfigMock).toHaveBeenCalledWith(false, contextUser, provider);
    expect(getCredentialMock).toHaveBeenCalledWith('', {
      credentialId: CREDENTIAL_ID,
      contextUser,
      subsystem: 'Accounting: Business Central',
    });
    expect(provider.GetEntityObject).not.toHaveBeenCalled();
  });

  it('should encode the tenant, environment and company in the token and API URLs', async () => {
    mockEntityLoads({
      'MJ: Company Integrations': connectorRow({
        ExternalSystemID: 'co?1',
        Configuration: JSON.stringify({ tenantId: 'ten/ant', environmentName: 'env name' }),
      }),
      'MJ: Credentials': credentialRow({ ClientId: 'client', ClientSecret: 'secret' }),
    });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ value: [] })));
    await action['InternalRunAction']({ Params: inputs({ CompanyID: COMPANY_ID, CompanyIntegrationID: CI_UAT }), ContextUser: contextUser } as never);

    await action['makeBCRequest']('journals', 'GET', undefined, contextUser);

    expect(getAccessTokenMock.mock.calls[0][0].TokenURL).toBe('https://login.microsoftonline.com/ten%2Fant/oauth2/v2.0/token');
    const [url] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.businesscentral.dynamics.com/v2.0/ten%2Fant/env%20name/api/v2.0/companies(co%3F1)/journals');
  });

  it('should refuse a Credential that cannot be loaded', async () => {
    mockEntityLoads({ 'MJ: Credentials': null });

    await expect(action['resolveBCConnection'](connectorRow() as never, COMPANY_ID, contextUser))
      .rejects.toThrow(/could not be loaded/);
  });

  describe('legacy connections (no CredentialID, no connector Configuration)', () => {
    function legacyRow(overrides: Row = {}): Row {
      return connectionRow(CI_PROD, 'BC', ERP_INTEGRATION.BusinessCentral, {
        AccessToken: 'legacy-token',
        TokenExpirationDate: null,
        CustomAttribute1: 'tenant-or-env',
        ExternalSystemID: 'bc-co',
        ...overrides,
      });
    }

    it('should keep reading the token from AccessToken and tenant and environment from CustomAttribute1', async () => {
      const loads = mockEntityLoads({});

      const connection = await action['resolveBCConnection'](legacyRow() as never, COMPANY_ID, contextUser);

      expect(connection).toEqual({
        AccessToken: 'legacy-token',
        TenantId: 'tenant-or-env',
        Environment: 'tenant-or-env',
        CompanyId: 'bc-co',
      });
      expect(getAccessTokenMock).not.toHaveBeenCalled();
      expect(loads).toEqual([]);
    });

    it('should build the same URL as before from a plain lookup', async () => {
      mockRunViewResults([legacyRow()]);
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ value: [] })));
      await action['InternalRunAction']({ Params: inputs({ CompanyID: COMPANY_ID }), ContextUser: contextUser } as never);

      await action['makeBCRequest']('journals', 'GET', undefined, contextUser);

      const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('https://api.businesscentral.dynamics.com/v2.0/tenant-or-env/tenant-or-env/api/v2.0/companies(bc-co)/journals');
      expect((init.headers as Record<string, string>).Authorization).toBe('Bearer legacy-token');
    });

    it('should keep the legacy errors for a missing BC company or tenant', async () => {
      await expect(action['resolveBCConnection'](legacyRow({ ExternalSystemID: null }) as never, COMPANY_ID, contextUser))
        .rejects.toThrow('Business Central Company ID not found. Set in CompanyIntegration.ExternalSystemID');
      await expect(action['resolveBCConnection'](legacyRow({ CustomAttribute1: null }) as never, COMPANY_ID, contextUser))
        .rejects.toThrow('Tenant ID not found. Set in CompanyIntegration.CustomAttribute1 or environment variable');
    });

    it('should stay legacy when the Configuration carries no tenant or environment', async () => {
      const connection = await action['resolveBCConnection'](
        legacyRow({ Configuration: JSON.stringify({ syncDirection: 'pull' }) }) as never,
        COMPANY_ID,
        contextUser,
      );

      expect(connection.AccessToken).toBe('legacy-token');
      expect(getAccessTokenMock).not.toHaveBeenCalled();
    });

    it('should log and ignore a Configuration that is not valid JSON', async () => {
      const connection = await action['resolveBCConnection'](
        legacyRow({ Configuration: '{not json' }) as never,
        COMPANY_ID,
        contextUser,
      );

      expect(connection.AccessToken).toBe('legacy-token');
      expect(LogError).toHaveBeenCalledWith(expect.stringContaining(`Configuration of CompanyIntegration ${CI_PROD} is not valid JSON`));
    });
  });
});

describe('GetBusinessCentralTokenManager', () => {
  const config = ResolveBusinessCentralConnectorConfig(
    CONNECTOR_COLUMNS,
    { tenantId: 'tenant', environmentName: 'production' },
    {},
  );

  beforeEach(() => {
    ClearBusinessCentralTokenManagers();
  });

  it('should keep one token manager per CompanyIntegration', () => {
    const first = GetBusinessCentralTokenManager(CI_UAT, config);

    expect(GetBusinessCentralTokenManager(CI_UAT.toUpperCase(), config)).toBe(first);
    expect(GetBusinessCentralTokenManager(CI_PROD, config)).not.toBe(first);
  });

  it('should start a new token manager when the connection\'s tenant changes', () => {
    const first = GetBusinessCentralTokenManager(CI_UAT, config);

    expect(GetBusinessCentralTokenManager(CI_UAT, { ...config, TenantId: 'other-tenant' })).not.toBe(first);
  });
});

// ─── Backward-compat RegisterClass keys ─────────────────────────────────────

describe('legacy RegisterClass keys', () => {
  it('should still construct every historically named action class', () => {
    const ctors = [
      CreateQuickBooksJournalEntryAction,
      GetQuickBooksTransactionsAction,
      GetQuickBooksAccountBalancesAction,
      GetQuickBooksGLCodesAction,
      GetBusinessCentralGLAccountsAction,
      GetBusinessCentralGeneralLedgerEntriesAction,
      GetBusinessCentralCustomersAction,
      GetBusinessCentralSalesInvoicesAction,
    ];
    for (const Ctor of ctors) {
      expect(new Ctor()).toBeInstanceOf(Ctor);
    }
  });
});

