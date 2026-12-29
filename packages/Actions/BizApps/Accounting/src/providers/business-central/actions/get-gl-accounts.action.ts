import { RegisterClass } from '@memberjunction/global';
import { BusinessCentralBaseAction, DEFAULT_BC_SCAN_PAGE_SIZE } from '../business-central-base.action';
import { ActionParam, ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { ACCOUNTING_VERBS, ERP_INTEGRATION, ErpPluginKey } from '../../../constants';
import { ChartOfAccount } from '../../../types';
import { EscapeODataString } from './get-general-ledger-entries.action';

/**
 * Raw account record returned by Microsoft Dynamics 365 Business Central API v2.0 `accounts`.
 */
interface BCAccountApiRecord {
    id: string;
    number: string;
    displayName: string;
    category?: string;
    subCategory?: string;
    accountType?: string;
    directPosting?: boolean;
    blocked?: boolean;
    netChange?: number;
    /** Not exposed by standard BC API v2.0 `accounts`; kept optional for fallback compatibility. */
    balance?: number;
    /** Not exposed by standard BC API v2.0 `accounts`; kept optional for fallback compatibility. */
    debitAmount?: number;
    /** Not exposed by standard BC API v2.0 `accounts`; kept optional for fallback compatibility. */
    creditAmount?: number;
    /** Not exposed by standard BC API v2.0 `accounts`; kept optional for fallback compatibility. */
    indentation?: number;
    lastModifiedDateTime?: string;
}

/**
 * Aggregated summary statistics for retrieved Business Central GL accounts.
 */
interface BCGLAccountSummary {
    totalAccounts: number;
    activeAccounts: number;
    blockedAccounts: number;
    postingAccounts: number;
    headerAccounts: number;
    accountsByCategory: Record<string, number>;
    accountsByType: Record<string, number>;
    /**
     * Sum of {@link BCGLAccount.debitAmount}. Not available from standard Business Central
     * API v2.0 `accounts` (`Microsoft.NAV.account`); always `0` on standard BC v2.0 responses
     * and kept only for backwards shape compatibility. Use `netBalance` instead.
     */
    totalDebit: number;
    /**
     * Sum of {@link BCGLAccount.creditAmount}. Not available from standard Business Central
     * API v2.0 `accounts` (`Microsoft.NAV.account`); always `0` on standard BC v2.0 responses
     * and kept only for backwards shape compatibility. Use `netBalance` instead.
     */
    totalCredit: number;
    /** Sum of {@link BCGLAccount.balance} (derived from Business Central API v2.0 `netChange`). */
    netBalance: number;
}

/**
 * Interface for a GL Account (Chart of Accounts) entry from Business Central.
 */
export interface BCGLAccount {
    id: string;
    number: string;
    displayName: string;
    category: string;
    subCategory: string;
    accountType: string;
    directPosting: boolean;
    /**
     * Cumulative account balance. Standard Business Central API v2.0 `accounts` exposes
     * `netChange` rather than a separate `balance` field, so this is populated from `netChange`
     * unless `balance` is explicitly supplied by a custom endpoint.
     */
    balance: number;
    blocked: boolean;
    lastModifiedDateTime: Date;
    /** G/L Account Net Change exposed by Business Central API v2.0 `accounts`. */
    netChange: number;
    /**
     * Not available from Business Central API v2.0 `accounts` (`Microsoft.NAV.account`).
     * Always `0` on standard BC v2.0 responses and kept only for shape compatibility.
     */
    debitAmount: number;
    /**
     * Not available from Business Central API v2.0 `accounts` (`Microsoft.NAV.account`).
     * Always `0` on standard BC v2.0 responses and kept only for shape compatibility.
     */
    creditAmount: number;
    /**
     * Not available from Business Central API v2.0 `accounts` (`Microsoft.NAV.account`).
     * Always `0` on standard BC v2.0 responses and kept only for shape compatibility.
     */
    indentation: number;
}

/**
 * Action to retrieve the Chart of Accounts from Microsoft Dynamics 365 Business Central
 */
@RegisterClass(BaseAction, ErpPluginKey(ACCOUNTING_VERBS.GetChartOfAccounts, ERP_INTEGRATION.BusinessCentral))
@RegisterClass(BaseAction, 'GetBusinessCentralGLAccountsAction')
export class GetBusinessCentralGLAccountsAction extends BusinessCentralBaseAction {
    
    /**
     * Description of the action
     */
    public get Description(): string {
        return 'Retrieves the Chart of Accounts (GL Accounts) from Microsoft Dynamics 365 Business Central';
    }

    /**
     * Main execution method
     */
    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        try {
            const contextUser = params.ContextUser;
            if (!contextUser) {
                return {
                    Success: false,
                    ResultCode: 'ERROR',
                    Message: 'Context user is required for Business Central API calls'
                };
            }

            // Store params for base class methods
            this.params = params.Params;

            const filters = this.buildAccountFilters(params.Params);
            // Business Central API v2.0 `accounts` exposes `netChange` and has no `balance` property,
            // so MinBalance / MaxBalance are applied post-read while paging through `accounts` until
            // MaxResults matching accounts are collected or the chart is exhausted.
            const minBalance = this.GetOptionalNumberParam(params.Params, 'MinBalance');
            const maxBalance = this.GetOptionalNumberParam(params.Params, 'MaxBalance');
            const hasBalanceFilter = minBalance !== undefined || maxBalance !== undefined;

            // Select only fields exposed by Business Central API v2.0 `accounts` (Microsoft.NAV.account).
            const select = [
                'id',
                'number',
                'displayName',
                'category',
                'subCategory',
                'accountType',
                'directPosting',
                'blocked',
                'netChange',
                'lastModifiedDateTime'
            ];

            const orderBy = 'number';
            const maxResults = this.ResolveMaxResults(params.Params, DEFAULT_BC_SCAN_PAGE_SIZE);
            const pageSize = hasBalanceFilter ? Math.max(maxResults, DEFAULT_BC_SCAN_PAGE_SIZE) : maxResults;

            const glAccounts = await this.QueryBCPages<BCAccountApiRecord, BCGLAccount>({
                Resource: 'accounts',
                Filters: filters,
                Select: select,
                OrderBy: orderBy,
                MaxResults: maxResults,
                PageSize: pageSize,
                ContextUser: contextUser,
                MapRecord: account => this.mapBCAccountToGLAccount(account),
                Predicate: hasBalanceFilter
                    ? account => this.isBalanceInRange(account.balance, minBalance, maxBalance)
                    : undefined
            });
            const chart: ChartOfAccount[] = glAccounts.map(a => ({
                id: a.id,
                code: a.number,
                name: a.displayName,
                accountType: a.accountType,
                isActive: !a.blocked
            }));

            const summary = this.calculateAccountSummary(glAccounts);

            this.setOutputParam(params.Params, 'GLAccounts', glAccounts);
            this.setOutputParam(params.Params, 'TotalCount', glAccounts.length);
            this.setOutputParam(params.Params, 'Summary', summary);
            this.setOutputParam(params.Params, 'Accounts', chart);

            return {
                Success: true,
                ResultCode: 'SUCCESS',
                Message: `Successfully retrieved ${glAccounts.length} GL accounts from Business Central`
            };

        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : 'Unknown error occurred';
            return {
                Success: false,
                ResultCode: 'ERROR',
                Message: errorMessage
            };
        }
    }

    /**
     * Builds OData $filter expressions using valid Business Central API v2.0 `accounts` fields.
     */
    private buildAccountFilters(params: ActionParam[]): string[] {
        const filters: string[] = [];

        const includeBlocked = this.getParamValue(params, 'IncludeBlocked');
        if (!includeBlocked) {
            filters.push('blocked eq false');
        }

        const accountTypes = this.getOptionalStringParam(params, 'AccountTypes');
        if (accountTypes) {
            const types = accountTypes.split(',').map(t => t.trim()).filter(t => t.length > 0);
            const typeFilters = types.map(type => `accountType eq '${EscapeODataString(this.EncodeBCAccountTypeEnumValue(type))}'`);
            if (typeFilters.length > 0) {
                filters.push(`(${typeFilters.join(' or ')})`);
            }
        }

        const categories = this.getOptionalStringParam(params, 'Categories');
        if (categories) {
            const cats = categories.split(',').map(c => c.trim()).filter(c => c.length > 0);
            const catFilters = cats.map(cat => `category eq '${EscapeODataString(this.EncodeBCODataEnumValue(cat))}'`);
            if (catFilters.length > 0) {
                filters.push(`(${catFilters.join(' or ')})`);
            }
        }

        return filters;
    }

    /**
     * Sets or appends an Output ActionParam in place.
     */
    private setOutputParam(params: ActionParam[], name: string, value: ActionParam['Value']): void {
        const existing = params.find(p => p.Name === name);
        if (existing) {
            existing.Value = value;
        } else {
            params.push({
                Name: name,
                Type: 'Output',
                Value: value
            });
        }
    }

    /**
     * Returns true when `balance` lies within the optional inclusive bounds.
     */
    private isBalanceInRange(balance: number, minBalance: number | undefined, maxBalance: number | undefined): boolean {
        if (minBalance !== undefined && balance < minBalance) {
            return false;
        }
        if (maxBalance !== undefined && balance > maxBalance) {
            return false;
        }
        return true;
    }

    /**
     * Maps a Business Central account to our standard GL Account interface
     */
    private mapBCAccountToGLAccount(bcAccount: BCAccountApiRecord): BCGLAccount {
        const netChange = bcAccount.netChange ?? 0;
        // BC API v2.0 `accounts` exposes `netChange` (the G/L Account Net Change FlowField,
        // which equals cumulative balance without a date filter) and has no `balance` field.
        const balance = bcAccount.balance ?? netChange;
        const category = bcAccount.category ? this.DecodeBCODataEnumValue(bcAccount.category).trim() : '';
        const accountType = bcAccount.accountType ? this.DecodeBCODataEnumValue(bcAccount.accountType).trim() : '';
        return {
            id: bcAccount.id,
            number: bcAccount.number,
            displayName: bcAccount.displayName,
            category,
            subCategory: bcAccount.subCategory || '',
            accountType,
            directPosting: bcAccount.directPosting || false,
            balance,
            blocked: bcAccount.blocked || false,
            lastModifiedDateTime: bcAccount.lastModifiedDateTime
                ? this.parseBCDate(bcAccount.lastModifiedDateTime)
                : new Date(0),
            netChange,
            // BC API v2.0 `accounts` does not expose debitAmount, creditAmount, or indentation;
            // default to 0 solely to preserve BCGLAccount shape compatibility.
            debitAmount: bcAccount.debitAmount ?? 0,
            creditAmount: bcAccount.creditAmount ?? 0,
            indentation: bcAccount.indentation ?? 0
        };
    }

    /**
     * Calculate account summary statistics
     */
    private calculateAccountSummary(accounts: BCGLAccount[]): BCGLAccountSummary {
        const summary: BCGLAccountSummary = {
            totalAccounts: accounts.length,
            activeAccounts: accounts.filter(a => !a.blocked).length,
            blockedAccounts: accounts.filter(a => a.blocked).length,
            postingAccounts: accounts.filter(a => a.directPosting).length,
            headerAccounts: accounts.filter(a => !a.directPosting).length,
            accountsByCategory: {},
            accountsByType: {},
            totalDebit: 0,
            totalCredit: 0,
            netBalance: 0
        };

        accounts.forEach(account => {
            // Count by category
            summary.accountsByCategory[account.category] = (summary.accountsByCategory[account.category] || 0) + 1;
            
            // Count by type
            summary.accountsByType[account.accountType] = (summary.accountsByType[account.accountType] || 0) + 1;
            
            // Sum totals (totalDebit/totalCredit remain 0 on standard BC API v2.0 `accounts`,
            // which omits debitAmount/creditAmount; netBalance sums netChange-backed balances)
            summary.totalDebit += account.debitAmount;
            summary.totalCredit += account.creditAmount;
            summary.netBalance += account.balance;
        });

        return summary;
    }

    /**
     * Define the parameters for this action
     */
    public get Params(): ActionParam[] {
        const baseParams = this.getCommonAccountingParams();
        
        const specificParams: ActionParam[] = [
            {
                Name: 'IncludeBlocked',
                Type: 'Input',
                Value: false
            },
            {
                Name: 'AccountTypes',
                Type: 'Input',
                Value: null
            },
            {
                Name: 'Categories',
                Type: 'Input',
                Value: null
            },
            {
                Name: 'MinBalance',
                Type: 'Input',
                Value: null
            },
            {
                Name: 'MaxBalance',
                Type: 'Input',
                Value: null
            },
            {
                Name: 'MaxResults',
                Type: 'Input',
                Value: 1000
            }
        ];

        return [...baseParams, ...specificParams];
    }
}