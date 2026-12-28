import { IsValidUUID, RegisterClass } from '@memberjunction/global';
import { LogError, UserInfo } from '@memberjunction/core';
import { BusinessCentralBaseAction } from '../business-central-base.action';
import { ActionParam, ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import { ACCOUNTING_VERBS, ERP_INTEGRATION, ErpPluginKey } from '../../../constants';

/**
 * Interface for a General Ledger Entry from Business Central
 */
export interface BCGeneralLedgerEntry {
    id: string;
    entryNumber: number;
    postingDate: Date;
    documentNumber: string;
    documentType: string;
    accountId: string;
    accountNumber: string;
    accountName: string;
    description: string;
    debitAmount: number;
    creditAmount: number;
    /** debitAmount - creditAmount; Business Central does not return it. */
    amount: number;
    lastModifiedDateTime: Date;
    dimensionSetLines?: BCDimensionSetLine[];
}

export interface BCDimensionSetLine {
    id: string;
    code: string;
    displayName: string;
    valueId: string;
    valueCode: string;
    valueDisplayName: string;
}

interface BCRawDimensionSetLine {
    id: string;
    code: string;
    displayName?: string;
    valueId: string;
    valueCode: string;
    valueDisplayName?: string;
}

interface BCRawGeneralLedgerEntry {
    id: string;
    entryNumber: number;
    postingDate: string;
    documentNumber?: string;
    documentType?: string;
    accountId?: string;
    accountNumber: string;
    accountName?: string;
    description?: string;
    debitAmount?: number;
    creditAmount?: number;
    lastModifiedDateTime: string;
    dimensionSetLines?: BCRawDimensionSetLine[];
}

interface BCAccountNameRecord {
    id?: string;
    displayName?: string;
}

interface BCGeneralLedgerEntrySummary {
    totalEntries: number;
    totalDebits: number;
    totalCredits: number;
    netAmount: number;
    earliestDate: Date | null;
    latestDate: Date | null;
    entriesByType: Record<string, number>;
    entriesByAccount: Record<string, { count: number; debit: number; credit: number }>;
    isBalanced: boolean;
}

/**
 * Action to retrieve General Ledger Entries from Microsoft Dynamics 365 Business Central
 */
@RegisterClass(BaseAction, ErpPluginKey(ACCOUNTING_VERBS.GetGLEntries, ERP_INTEGRATION.BusinessCentral))
@RegisterClass(BaseAction, 'GetBusinessCentralGeneralLedgerEntriesAction')
export class GetBusinessCentralGeneralLedgerEntriesAction extends BusinessCentralBaseAction {
    // ProtocolLimit: Business Central OData v4 filter AST limit is 100 nodes (4n - 1 for n clauses) and URLs cap around 2 KB; 20 keeps each batch at 79 nodes
    private static readonly ACCOUNT_LOOKUP_BATCH_SIZE = 20;
    // Default Business Central generalLedgerEntries page size when caller omits MaxResults
    private static readonly DEFAULT_MAX_RESULTS = 500;
    private static readonly GL_ENTRY_SELECT_FIELDS: string[] = [
        'id',
        'entryNumber',
        'postingDate',
        'documentNumber',
        'documentType',
        'accountId',
        'accountNumber',
        'description',
        'debitAmount',
        'creditAmount',
        'lastModifiedDateTime'
    ];

    /**
     * Description of the action
     */
    public get Description(): string {
        return 'Retrieves General Ledger Entries (journal entries) from Microsoft Dynamics 365 Business Central';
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

            // Business Central's generalLedgerEntry has no `amount` property, so MinAmount / MaxAmount
            // are applied after the read to the computed amount (debitAmount - creditAmount).
            const minAmount = this.getOptionalNumberParam(params.Params, 'MinAmount');
            const maxAmount = this.getOptionalNumberParam(params.Params, 'MaxAmount');
            // Code-only opt-out for programmatic callers (forwarded unchanged by GetGLEntriesAction);
            // declaring ResolveAccountNames in metadata/actions/.bizapps-actions.json is tracked as a follow-up.
            const resolveAccountNames = this.getOptionalBooleanParam(params.Params, 'ResolveAccountNames', true);

            const bcEntries = await this.queryGeneralLedgerEntries(params.Params, contextUser);
            const filteredEntries = bcEntries.filter(entry =>
                this.isAmountInRange(this.computeEntryAmount(entry), minAmount, maxAmount)
            );
            const accountNamesById = resolveAccountNames
                ? await this.resolveAccountNames(filteredEntries, contextUser)
                : new Map<string, string>();
            const glEntries = filteredEntries.map(entry =>
                this.mapBCEntryToGLEntry(entry, accountNamesById, resolveAccountNames)
            );

            const summary = this.calculateEntrySummary(glEntries);
            this.writeOutputParams(params.Params, glEntries, summary);

            return {
                Success: true,
                ResultCode: 'SUCCESS',
                Message: `Successfully retrieved ${glEntries.length} general ledger entries from Business Central`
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
     * Queries generalLedgerEntries from Business Central using the configured filters and options.
     */
    private async queryGeneralLedgerEntries(
        params: ActionParam[],
        contextUser: UserInfo
    ): Promise<BCRawGeneralLedgerEntry[]> {
        const filters = this.buildEntryFilters(params);
        const includeDimensions = this.getOptionalBooleanParam(params, 'IncludeDimensions', false);
        const rawMaxResults = this.getOptionalNumberParam(params, 'MaxResults');
        const maxResults = rawMaxResults && rawMaxResults > 0
            ? rawMaxResults
            : GetBusinessCentralGeneralLedgerEntriesAction.DEFAULT_MAX_RESULTS;

        const response = await this.queryBC<{ value?: BCRawGeneralLedgerEntry[] }>(
            'generalLedgerEntries',
            filters,
            GetBusinessCentralGeneralLedgerEntriesAction.GL_ENTRY_SELECT_FIELDS,
            includeDimensions ? ['dimensionSetLines'] : [],
            'postingDate desc,entryNumber desc',
            maxResults,
            contextUser
        );
        return response?.value ?? [];
    }

    /**
     * Builds the OData filter clauses for the generalLedgerEntries query.
     */
    private buildEntryFilters(params: ActionParam[]): string[] {
        const filters: string[] = [];

        const startDate = this.getOptionalDateParam(params, 'StartDate');
        if (startDate) {
            filters.push(`postingDate ge ${this.formatBCDate(startDate)}`);
        }

        const endDate = this.getOptionalDateParam(params, 'EndDate');
        if (endDate) {
            filters.push(`postingDate le ${this.formatBCDate(endDate)}`);
        }

        const accountNumber = this.getOptionalStringParam(params, 'AccountNumber');
        if (accountNumber) {
            filters.push(`accountNumber eq '${EscapeODataString(accountNumber)}'`);
        }

        const documentNumber = this.getOptionalStringParam(params, 'DocumentNumber');
        if (documentNumber) {
            filters.push(`documentNumber eq '${EscapeODataString(documentNumber)}'`);
        }

        const documentType = this.getOptionalStringParam(params, 'DocumentType');
        if (documentType) {
            filters.push(`documentType eq '${EscapeODataString(documentType)}'`);
        }

        return filters;
    }

    /**
     * Resolves display names for all distinct accountIds missing an accountName using
     * chunked OData `$filter` batch queries against Business Central API v2.0 `accounts`.
     */
    private async resolveAccountNames(
        entries: BCRawGeneralLedgerEntry[],
        contextUser: UserInfo
    ): Promise<Map<string, string>> {
        const accountNames = new Map<string, string>();
        const distinctIds = this.collectAccountIdsToResolve(entries);
        if (distinctIds.length === 0) {
            return accountNames;
        }

        const batchSize = GetBusinessCentralGeneralLedgerEntriesAction.ACCOUNT_LOOKUP_BATCH_SIZE;
        for (let i = 0; i < distinctIds.length; i += batchSize) {
            const batch = distinctIds.slice(i, i + batchSize);
            await this.fetchAccountNameBatch(batch, accountNames, contextUser);
        }

        return accountNames;
    }

    /**
     * Collects case-insensitively deduplicated accountIds from entries that do not already carry an accountName.
     */
    private collectAccountIdsToResolve(entries: BCRawGeneralLedgerEntry[]): string[] {
        const seen = new Set<string>();
        const distinctIds: string[] = [];

        for (const entry of entries) {
            if (entry.accountName?.trim() || !entry.accountId) {
                continue;
            }
            const trimmedId = entry.accountId.trim();
            if (!trimmedId) {
                continue;
            }
            const normalizedKey = this.normalizeAccountId(trimmedId);
            if (!seen.has(normalizedKey)) {
                seen.add(normalizedKey);
                distinctIds.push(trimmedId);
            }
        }

        return distinctIds;
    }

    /**
     * Queries a single batch of account IDs from Business Central API v2.0 `accounts`
     * and records their displayNames. Logs and swallows errors so entries fall back to accountNumber.
     */
    private async fetchAccountNameBatch(
        accountIds: string[],
        accountNames: Map<string, string>,
        contextUser: UserInfo
    ): Promise<void> {
        const filter = accountIds.map(id => this.buildAccountIdFilterClause(id)).join(' or ');
        try {
            const response = await this.queryBC<{ value?: BCAccountNameRecord[] }>(
                'accounts',
                [filter],
                ['id', 'displayName'],
                undefined,
                undefined,
                undefined,
                contextUser
            );
            for (const account of response?.value ?? []) {
                if (account.id && account.displayName?.trim()) {
                    accountNames.set(this.normalizeAccountId(account.id), account.displayName);
                }
            }
        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : String(error);
            LogError(`GetBusinessCentralGeneralLedgerEntriesAction: failed to resolve account names for ${accountIds.length} account(s): ${errorMessage}`);
        }
    }

    /**
     * Formats an `id eq ...` OData filter clause. Business Central API v2.0 `accounts.id`
     * is `Edm.Guid` (unquoted literal in OData v4); non-UUID values are escaped as strings.
     */
    private buildAccountIdFilterClause(accountId: string): string {
        if (IsValidUUID(accountId)) {
            return `id eq ${accountId}`;
        }
        return `id eq '${EscapeODataString(accountId)}'`;
    }

    /**
     * Normalizes an account ID for case-insensitive map lookups across UUID casings.
     */
    private normalizeAccountId(accountId: string): string {
        return accountId.trim().toLowerCase();
    }

    /**
     * Maps a Business Central GL entry to our standard interface using pre-resolved account names.
     */
    private mapBCEntryToGLEntry(
        bcEntry: BCRawGeneralLedgerEntry,
        accountNames: Map<string, string>,
        resolveAccountNames: boolean = true
    ): BCGeneralLedgerEntry {
        const accountName = this.resolveEntryAccountName(bcEntry, accountNames, resolveAccountNames);

        return {
            id: bcEntry.id,
            entryNumber: bcEntry.entryNumber,
            postingDate: this.parseBCDate(bcEntry.postingDate),
            documentNumber: bcEntry.documentNumber || '',
            documentType: bcEntry.documentType || '',
            accountId: bcEntry.accountId || '',
            accountNumber: bcEntry.accountNumber,
            accountName,
            description: bcEntry.description || '',
            debitAmount: bcEntry.debitAmount || 0,
            creditAmount: bcEntry.creditAmount || 0,
            amount: this.computeEntryAmount(bcEntry),
            lastModifiedDateTime: this.parseBCDate(bcEntry.lastModifiedDateTime),
            dimensionSetLines: bcEntry.dimensionSetLines ? this.mapDimensionSetLines(bcEntry.dimensionSetLines) : undefined
        };
    }

    /**
     * Picks the entry's accountName from the entry itself, the pre-resolved lookup map,
     * or falls back to accountNumber when resolution was attempted and the lookup missed or failed.
     */
    private resolveEntryAccountName(
        bcEntry: BCRawGeneralLedgerEntry,
        accountNames: Map<string, string>,
        resolveAccountNames: boolean
    ): string {
        if (bcEntry.accountName?.trim()) {
            return bcEntry.accountName;
        }
        if (!resolveAccountNames || !bcEntry.accountId) {
            return '';
        }
        const trimmedId = bcEntry.accountId.trim();
        if (!trimmedId) {
            return '';
        }
        const resolved = accountNames.get(trimmedId) ?? accountNames.get(this.normalizeAccountId(trimmedId));
        return resolved || bcEntry.accountNumber || '';
    }

    /**
     * Writes GLEntries, TotalCount, and Summary output parameters onto the action's Params array.
     */
    private writeOutputParams(
        params: ActionParam[],
        glEntries: BCGeneralLedgerEntry[],
        summary: BCGeneralLedgerEntrySummary
    ): void {
        this.setOutputParam(params, 'GLEntries', glEntries);
        this.setOutputParam(params, 'TotalCount', glEntries.length);
        this.setOutputParam(params, 'Summary', summary);
    }

    private setOutputParam(
        params: ActionParam[],
        name: string,
        value: BCGeneralLedgerEntry[] | number | BCGeneralLedgerEntrySummary
    ): void {
        const existing = params.find(p => p.Name === name);
        if (existing) {
            existing.Value = value;
            return;
        }
        params.push({ Name: name, Type: 'Output', Value: value });
    }

    /**
     * The entry's signed amount: debitAmount - creditAmount. Business Central API v2.0 returns
     * only the two sides, not a combined `amount`.
     */
    private computeEntryAmount(bcEntry: { debitAmount?: number; creditAmount?: number }): number {
        return (bcEntry.debitAmount || 0) - (bcEntry.creditAmount || 0);
    }

    /** True when `amount` lies within the optional inclusive bounds. */
    private isAmountInRange(amount: number, minAmount: number | undefined, maxAmount: number | undefined): boolean {
        if (minAmount !== undefined && amount < minAmount) {
            return false;
        }
        if (maxAmount !== undefined && amount > maxAmount) {
            return false;
        }
        return true;
    }

    /**
     * A param's value as a Date, or `undefined` when it is absent or blank.
     */
    private getOptionalDateParam(params: ActionParam[], name: string): Date | undefined {
        const param = params.find(p => p.Name === name);
        if (!param || param.Value === null || param.Value === undefined || param.Value === '') {
            return undefined;
        }
        if (param.Value instanceof Date) {
            return param.Value;
        }
        const text = String(param.Value).trim();
        return text.length > 0 ? new Date(text) : undefined;
    }

    /**
     * A param's value as a finite number, or `undefined` when it is absent, blank or not numeric.
     */
    private getOptionalNumberParam(params: ActionParam[], name: string): number | undefined {
        const text = this.getOptionalStringParam(params, name);
        if (text === undefined) {
            return undefined;
        }
        const value = Number(text);
        return Number.isFinite(value) ? value : undefined;
    }

    /**
     * A param's value as a boolean, or `defaultValue` when absent, blank, or unrecognized.
     */
    private getOptionalBooleanParam(params: ActionParam[], name: string, defaultValue: boolean): boolean {
        const param = params.find(p => p.Name === name);
        if (!param || param.Value === null || param.Value === undefined) {
            return defaultValue;
        }
        if (typeof param.Value === 'boolean') {
            return param.Value;
        }
        const normalized = String(param.Value).trim().toLowerCase();
        if (normalized === 'true' || normalized === '1' || normalized === 'yes') {
            return true;
        }
        if (normalized === 'false' || normalized === '0' || normalized === 'no') {
            return false;
        }
        return defaultValue;
    }

    /**
     * Map dimension set lines
     */
    private mapDimensionSetLines(dimensions: BCRawDimensionSetLine[]): BCDimensionSetLine[] {
        return dimensions.map(dim => ({
            id: dim.id,
            code: dim.code,
            displayName: dim.displayName || dim.code,
            valueId: dim.valueId,
            valueCode: dim.valueCode,
            valueDisplayName: dim.valueDisplayName || dim.valueCode
        }));
    }

    /**
     * Calculate entry summary statistics
     */
    private calculateEntrySummary(entries: BCGeneralLedgerEntry[]): BCGeneralLedgerEntrySummary {
        const summary: BCGeneralLedgerEntrySummary = {
            totalEntries: entries.length,
            totalDebits: 0,
            totalCredits: 0,
            netAmount: 0,
            earliestDate: null,
            latestDate: null,
            entriesByType: {},
            entriesByAccount: {},
            isBalanced: true
        };

        entries.forEach(entry => {
            // Sum totals
            summary.totalDebits += entry.debitAmount;
            summary.totalCredits += entry.creditAmount;
            summary.netAmount += entry.amount;

            // Track dates
            if (!summary.earliestDate || entry.postingDate < summary.earliestDate) {
                summary.earliestDate = entry.postingDate;
            }
            if (!summary.latestDate || entry.postingDate > summary.latestDate) {
                summary.latestDate = entry.postingDate;
            }

            // Count by type
            const type = entry.documentType || 'Other';
            summary.entriesByType[type] = (summary.entriesByType[type] || 0) + 1;

            // Sum by account
            const accountKey = `${entry.accountNumber} - ${entry.accountName}`;
            if (!summary.entriesByAccount[accountKey]) {
                summary.entriesByAccount[accountKey] = { count: 0, debit: 0, credit: 0 };
            }
            summary.entriesByAccount[accountKey].count++;
            summary.entriesByAccount[accountKey].debit += entry.debitAmount;
            summary.entriesByAccount[accountKey].credit += entry.creditAmount;
        });

        // Check if balanced (debits = credits)
        summary.isBalanced = Math.abs(summary.totalDebits - summary.totalCredits) < 0.01;

        return summary;
    }

    /**
     * Define the parameters for this action
     */
    public get Params(): ActionParam[] {
        const baseParams = this.getCommonAccountingParams();

        const specificParams: ActionParam[] = [
            {
                Name: 'StartDate',
                Type: 'Input',
                Value: null
            },
            {
                Name: 'EndDate',
                Type: 'Input',
                Value: null
            },
            {
                Name: 'AccountNumber',
                Type: 'Input',
                Value: null
            },
            {
                Name: 'DocumentNumber',
                Type: 'Input',
                Value: null
            },
            {
                Name: 'DocumentType',
                Type: 'Input',
                Value: null
            },
            {
                Name: 'MinAmount',
                Type: 'Input',
                Value: null
            },
            {
                Name: 'MaxAmount',
                Type: 'Input',
                Value: null
            },
            {
                Name: 'IncludeDimensions',
                Type: 'Input',
                Value: false
            },
            {
                // Code-only opt-out for programmatic callers (forwarded by GetGLEntriesAction);
                // adding to metadata/actions/.bizapps-actions.json (MJ: Action Params) is tracked as a follow-up.
                Name: 'ResolveAccountNames',
                Type: 'Input',
                Value: true
            },
            {
                Name: 'MaxResults',
                Type: 'Input',
                Value: GetBusinessCentralGeneralLedgerEntriesAction.DEFAULT_MAX_RESULTS
            }
        ];

        return [...baseParams, ...specificParams];
    }
}

/** Escapes a value for a single-quoted OData string literal (a quote is doubled). */
export function EscapeODataString(value: string): string {
    return value.replace(/'/g, "''");
}
