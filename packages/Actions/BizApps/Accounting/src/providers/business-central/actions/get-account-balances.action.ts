import { RegisterClass } from '@memberjunction/global';
import { BusinessCentralBaseAction } from '../business-central-base.action';
import { ActionParam, ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { ACCOUNTING_VERBS, ERP_INTEGRATION, ErpPluginKey } from '../../../constants';
import { AccountBalance } from '../../../types';
import { EscapeODataString } from './get-general-ledger-entries.action';

/**
 * Raw account record returned by Microsoft Dynamics 365 Business Central API v2.0 `accounts`.
 */
interface BCAccountBalanceRecord {
    id: string;
    number: string;
    displayName: string;
    netChange?: number;
    /** Not exposed by standard BC API v2.0 `accounts`; kept optional for fallback compatibility. */
    balance?: number;
    category?: string;
    accountType?: string;
    blocked?: boolean;
}

/**
 * Account balances from Business Central `accounts`.
 * accountCode is the ERP account number (AM-4).
 */
@RegisterClass(BaseAction, ErpPluginKey(ACCOUNTING_VERBS.GetAccountBalances, ERP_INTEGRATION.BusinessCentral))
export class GetBusinessCentralAccountBalancesAction extends BusinessCentralBaseAction {

    public get Description(): string {
        return 'Retrieves account balances from Microsoft Dynamics 365 Business Central';
    }

    protected async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        try {
            const contextUser = params.ContextUser;
            if (!contextUser) {
                return {
                    Success: false,
                    ResultCode: 'ERROR',
                    Message: 'Context user is required for Business Central API calls',
                    Params: params.Params
                };
            }

            this.params = params.Params;

            const asOfDateRaw = this.getOptionalStringParam(params.Params, 'AsOfDate');
            const asOfDate = asOfDateRaw ? new Date(asOfDateRaw) : new Date();
            const filters = this.buildAccountFilters(params.Params);
            const maxResults = Number(this.getParamValue(params.Params, 'MaxResults')) || 1000;

            // BC API v2.0 `accounts` exposes `netChange` (not `balance`).
            const response = await this.queryBC<{ value?: BCAccountBalanceRecord[] }>(
                'accounts',
                filters,
                ['id', 'number', 'displayName', 'netChange', 'category', 'accountType', 'blocked'],
                undefined,
                'number',
                maxResults,
                contextUser
            );

            const includeZero = this.getParamValue(params.Params, 'IncludeZeroBalances') !== false;
            const accountBalances: AccountBalance[] = (response.value || [])
                .map(account => this.mapAccount(account, asOfDate))
                .filter(b => includeZero || b.currentBalance !== 0);

            const outputParams: ActionParam[] = [
                { Name: 'AccountBalances', Value: accountBalances, Type: 'Output' },
                { Name: 'TotalAccounts', Value: accountBalances.length, Type: 'Output' }
            ];

            return {
                Success: true,
                ResultCode: 'SUCCESS',
                Params: [...params.Params, ...outputParams],
                Message: `Successfully retrieved ${accountBalances.length} account balances from Business Central`
            };
        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : 'Unknown error occurred';
            return {
                Success: false,
                ResultCode: 'ERROR',
                Message: errorMessage,
                Params: params.Params
            };
        }
    }

    private buildAccountFilters(params: ActionParam[]): string[] {
        const filters: string[] = [];
        if (!this.getParamValue(params, 'IncludeBlocked')) {
            filters.push('blocked eq false');
        }

        const categories = this.getOptionalStringParam(params, 'AccountTypes');
        if (categories) {
            const cats = categories.split(',').map(c => c.trim()).filter(c => c.length > 0);
            const catFilters = cats.map(cat => `category eq '${EscapeODataString(cat)}'`);
            if (catFilters.length > 0) {
                filters.push(`(${catFilters.join(' or ')})`);
            }
        }

        return filters;
    }

    private mapAccount(account: BCAccountBalanceRecord, asOfDate: Date): AccountBalance {
        const category = account.category || '';
        return {
            accountId: account.id,
            accountCode: account.number,
            accountName: account.displayName,
            accountType: this.mapAccountCategory(category) || category,
            currentBalance: account.netChange ?? account.balance ?? 0,
            asOfDate,
            isActive: !account.blocked
        };
    }

    public get Params(): ActionParam[] {
        return [
            ...this.getCommonAccountingParams(),
            { Name: 'AsOfDate', Type: 'Input', Value: null },
            { Name: 'AccountTypes', Type: 'Input', Value: null },
            { Name: 'IncludeBlocked', Type: 'Input', Value: false },
            { Name: 'IncludeZeroBalances', Type: 'Input', Value: true },
            { Name: 'MaxResults', Type: 'Input', Value: 1000 }
        ];
    }
}
