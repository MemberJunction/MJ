/**
 * Shared shapes for ERP accounting verbs. Provider plugins may emit extra
 * fields; callers of the verb set should rely on these.
 */

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface JournalEntryLine {
    /** Provider account id (QBO Account.Id / BC accountId). */
    accountId?: string;
    /** ERP account number — preferred when posting (AM-4). */
    accountNumber?: string;
    debit?: number;
    credit?: number;
    description?: string;
    dimensions?: Array<{ code: string; valueCode: string }>;
    entityType?: 'Customer' | 'Vendor' | 'Employee';
    entityId?: string;
    classId?: string;
    departmentId?: string;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ChartOfAccount {
    id: string;
    code: string;
    name: string;
    accountType: string;
    isActive: boolean;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface AccountBalance {
    accountId: string;
    accountCode: string;
    accountName: string;
    accountType: string;
    accountSubType?: string;
    normalBalance?: 'Debit' | 'Credit';
    currentBalance: number;
    balanceWithSubAccounts?: number;
    currency?: string;
    asOfDate: Date;
    isActive?: boolean;
    level?: number;
    parentAccountId?: string;
    parentAccountName?: string;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface DimensionValue {
    code: string;
    displayName: string;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface Dimension {
    code: string;
    displayName: string;
    values: DimensionValue[];
}

export interface ResolvedAccountingIntegration {
    /**
     * The connection's Integration name as stored (`vwCompanyIntegrations.Integration`). It may be
     * an alias such as `business-central`; map it with `CanonicalERPIntegrationName` before
     * building a plugin key.
     */
    Name: string;
    CompanyIntegrationID: string;
    CompanyID: string;
    IntegrationID: string;
}
