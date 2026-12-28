import { LogStatus } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { BusinessCentralBaseAction, DEFAULT_BC_SCAN_PAGE_SIZE } from '../business-central-base.action';
import { ActionParam, ActionResultSimple, AIDirective, RunActionParams } from '@memberjunction/actions-base';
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

interface ResolvedAsOfDate {
    /** Actual snapshot timestamp of the current balances returned by Business Central `accounts`. */
    EffectiveAsOfDate: Date;
    /** Warning text when the caller supplied a non-current `AsOfDate` that BC `accounts` cannot filter on. */
    HistoricalDateWarning?: string;
    /** Validation error when `AsOfDate` is supplied but cannot be parsed as a valid date. */
    ValidationError?: string;
}

/**
 * Current account balances from Business Central API v2.0 `accounts`.
 *
 * Business Central API v2.0 `accounts` exposes current `netChange` balances only and has no
 * historical date filter. When a caller passes a non-current `AsOfDate`, returned rows carry
 * the current snapshot date and the result includes a warning in `Message` and `AIDirectives`.
 * `accountCode` is the ERP account number (AM-4).
 */
@RegisterClass(BaseAction, ErpPluginKey(ACCOUNTING_VERBS.GetAccountBalances, ERP_INTEGRATION.BusinessCentral))
export class GetBusinessCentralAccountBalancesAction extends BusinessCentralBaseAction {

    public get Description(): string {
        return 'Retrieves current account balances from Microsoft Dynamics 365 Business Central (API v2.0 accounts exposes current netChange only; historical AsOfDate filtering is not supported)';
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
            const resolvedDate = this.resolveAsOfDate(asOfDateRaw);
            if (resolvedDate.ValidationError) {
                return {
                    Success: false,
                    ResultCode: 'VALIDATION_ERROR',
                    Message: resolvedDate.ValidationError,
                    Params: params.Params
                };
            }

            const filters = this.buildAccountFilters(params.Params);
            const includeZero = this.getParamValue(params.Params, 'IncludeZeroBalances') !== false;
            const maxResults = this.ResolveMaxResults(params.Params, DEFAULT_BC_SCAN_PAGE_SIZE);
            const pageSize = includeZero ? maxResults : Math.max(maxResults, DEFAULT_BC_SCAN_PAGE_SIZE);

            // BC API v2.0 `accounts` exposes current `netChange` (not `balance`) and does not accept
            // a historical date filter. Page before applying MaxResults when filtering out zero balances.
            const accountBalances = await this.QueryBCPages<BCAccountBalanceRecord, AccountBalance>({
                Resource: 'accounts',
                Filters: filters,
                Select: ['id', 'number', 'displayName', 'netChange', 'category', 'accountType', 'blocked'],
                OrderBy: 'number',
                MaxResults: maxResults,
                PageSize: pageSize,
                ContextUser: contextUser,
                MapRecord: account => this.mapAccount(account, resolvedDate.EffectiveAsOfDate),
                Predicate: includeZero ? undefined : balance => balance.currentBalance !== 0
            });

            const outputParams: ActionParam[] = [
                { Name: 'AccountBalances', Value: accountBalances, Type: 'Output' },
                { Name: 'TotalAccounts', Value: accountBalances.length, Type: 'Output' }
            ];

            let message = `Successfully retrieved ${accountBalances.length} account balances from Business Central`;
            let aiDirectives: AIDirective[] | undefined;
            if (resolvedDate.HistoricalDateWarning) {
                LogStatus(`GetBusinessCentralAccountBalancesAction: ${resolvedDate.HistoricalDateWarning}`);
                message = `${message}. Warning: ${resolvedDate.HistoricalDateWarning}`;
                aiDirectives = [
                    {
                        Message: resolvedDate.HistoricalDateWarning,
                        Type: 'context',
                        Priority: 'high'
                    }
                ];
            }

            return {
                Success: true,
                ResultCode: 'SUCCESS',
                Params: [...params.Params, ...outputParams],
                Message: message,
                ...(aiDirectives ? { AIDirectives: aiDirectives } : {})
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

    /**
     * Validates an optional `AsOfDate` input and emits a warning when it differs from today's
     * UTC date, since Business Central API v2.0 `accounts` returns current balances only.
     */
    private resolveAsOfDate(asOfDateRaw: string | undefined): ResolvedAsOfDate {
        const now = new Date();
        if (!asOfDateRaw) {
            return { EffectiveAsOfDate: now };
        }

        const parsed = new Date(asOfDateRaw);
        if (Number.isNaN(parsed.getTime())) {
            return {
                EffectiveAsOfDate: now,
                ValidationError: `Invalid AsOfDate '${asOfDateRaw}': expected an ISO date string (YYYY-MM-DD)`
            };
        }

        const todayIso = this.formatBCDate(now);
        const requestedIso = this.formatBCDate(parsed);
        if (requestedIso !== todayIso) {
            return {
                EffectiveAsOfDate: now,
                HistoricalDateWarning:
                    `Business Central API v2.0 accounts returns current balances (netChange) only and does not support historical AsOfDate filtering. Returned balances reflect current balances as of ${todayIso}, not ${requestedIso}.`
            };
        }

        return { EffectiveAsOfDate: now };
    }

    private buildAccountFilters(params: ActionParam[]): string[] {
        const filters: string[] = [];
        if (!this.getParamValue(params, 'IncludeBlocked')) {
            filters.push('blocked eq false');
        }

        const categories = this.getOptionalStringParam(params, 'AccountTypes');
        if (categories) {
            const cats = categories.split(',').map(c => c.trim()).filter(c => c.length > 0);
            const catFilters = cats.map(cat => `category eq '${EscapeODataString(this.EncodeBCODataEnumValue(cat))}'`);
            if (catFilters.length > 0) {
                filters.push(`(${catFilters.join(' or ')})`);
            }
        }

        return filters;
    }

    private mapAccount(account: BCAccountBalanceRecord, asOfDate: Date): AccountBalance {
        const category = this.DecodeBCODataEnumValue(account.category || '').trim();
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
