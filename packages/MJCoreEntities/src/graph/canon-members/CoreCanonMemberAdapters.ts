import { BaseEntity, EntityAlternateBaseViewInfo, ExtractAlternateBaseViewFromDisplayState } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import {
    ApprovalStateOf,
    ComputeComponentFingerprintAsync,
    ComputeDashboardFingerprintAsync,
    ComputeQueryFingerprintAsync,
    ComputeUserViewFingerprintAsync,
    IsApprovedFingerprintMissing,
    QueryDefinitionRowsFromEngine,
    type ApprovalState,
    type ComponentDefinitionFields,
    type DashboardDefinitionFields,
    type QueryDefinitionFields,
    type UserViewDefinitionFields,
} from '../../custom/approvals';
import {
    MJActionEntity,
    MJAIAgentExampleEntity,
    MJAIAgentNoteEntity,
    MJAISkillEntity,
    MJComponentEntity,
    MJDashboardEntity,
    MJEntityAlternateBaseViewEntity,
    MJGraphConceptEntity,
    MJGraphEdgeEntity,
    MJQueryEntity,
    MJUserViewEntity,
} from '../../generated/entity_subclasses';
import {
    BaseCanonMemberAdapter,
    FormatStaleMemberWarning,
    type CanonMemberEvaluation,
    type CanonMemberEvaluationContext,
    type CanonMemberFieldBag,
    type CanonMemberRecord,
    type CanonState,
} from './BaseCanonMemberAdapter';
import {
    CanonMemberAdapterRegistry,
    MarkCoreCanonMemberAdapter,
    type CoreCanonMemberAdapterEntry,
} from './CanonMemberAdapterRegistry';

function readString(row: CanonMemberFieldBag, key: string): string | null {
    const val = row[key];
    return typeof val === 'string' ? val : null;
}

function readBoolean(row: CanonMemberFieldBag, key: string): boolean {
    const val = row[key];
    if (typeof val === 'boolean') {
        return val;
    }
    if (typeof val === 'number') {
        return val !== 0;
    }
    if (typeof val === 'string') {
        const lower = val.trim().toLowerCase();
        if (lower === 'true' || lower === '1' || lower === 'yes') {
            return true;
        }
        if (lower === 'false' || lower === '0' || lower === 'no' || lower === '') {
            return false;
        }
    }
    return false;
}

function readDate(row: CanonMemberFieldBag, key: string): Date | null {
    const val = row[key];
    if (val instanceof Date) {
        return Number.isNaN(val.getTime()) ? null : val;
    }
    if (typeof val === 'string' && val.trim().length > 0) {
        const parsed = new Date(val);
        return Number.isNaN(parsed.getTime()) ? null : parsed;
    }
    return null;
}

function fingerprintedResult(
    entityName: string,
    label: string | null,
    approvalState: ApprovalState,
    approvedAt: Date | null,
    approvedByUserID: string | null,
    approvedFingerprint: string | null,
    nonApprovedFallback: CanonState,
): CanonMemberEvaluation {
    let state: CanonState;
    if (approvalState === 'Current') {
        state = 'Approved';
    } else if (approvalState === 'Stale') {
        state = 'Stale';
    } else {
        state = nonApprovedFallback;
    }
    return {
        State: state,
        IsFingerprinted: true,
        StaleWarning: state === 'Stale' ? FormatStaleMemberWarning(entityName, label, approvedAt) : undefined,
        ApprovedAt: approvedAt,
        ApprovedByUserID: approvedByUserID,
        ApprovedFingerprint: approvedFingerprint,
    };
}

/**
 * D55: an item marked Approved with no fingerprint on record is treated as approved; a missing
 * fingerprint is not evidence of a change. `FingerprintNotRecorded` tells the server to record the
 * fingerprint from the definition as it stands now (see `CanonFingerprintRecording`).
 */
function approvedWithoutRecordedFingerprint(approvedAt: Date | null, approvedByUserID: string | null): CanonMemberEvaluation {
    return {
        State: 'Approved',
        IsFingerprinted: true,
        ApprovedAt: approvedAt,
        ApprovedByUserID: approvedByUserID,
        ApprovedFingerprint: null,
        FingerprintNotRecorded: true,
    };
}

/**
 * D55: no fingerprint is on record only when the row carries the `ApprovedFingerprint` key with no
 * value. A row from which field-level security left the key out is not that case: it fails closed
 * and is compared like any other fingerprint, so it reads as `Stale`.
 */
function bagFingerprintNotRecorded(record: CanonMemberFieldBag): boolean {
    return 'ApprovedFingerprint' in record && IsApprovedFingerprintMissing(readString(record, 'ApprovedFingerprint'));
}

function nonFingerprintedResult(
    state: CanonState,
    approvedAt: Date | null = null,
    approvedByUserID: string | null = null,
): CanonMemberEvaluation {
    return {
        State: state,
        IsFingerprinted: false,
        ApprovedAt: approvedAt,
        ApprovedByUserID: approvedByUserID,
        ApprovedFingerprint: null,
    };
}

// -----------------------------------------------------------------------------
// 1–4: Fingerprinted Canon Member Adapters
// -----------------------------------------------------------------------------

/**
 * Canon member adapter for `MJ: Queries` (fingerprinted via `ComputeQueryFingerprintAsync`).
 */
@RegisterClass(BaseCanonMemberAdapter, 'MJ: Queries')
export class QueryCanonMemberAdapter extends BaseCanonMemberAdapter {
    public get EntityName(): string {
        return 'MJ: Queries';
    }

    public override get IsFingerprinted(): boolean {
        return true;
    }

    public override get RequiredFields(): readonly string[] {
        return ['ID', 'Name', 'Status', 'ApprovedFingerprint', 'ApprovedAt', 'ApprovedByUserID', 'SQL', 'UsesTemplate', 'ExternalDataSourceID'];
    }

    public override async Evaluate(record: CanonMemberRecord, ctx?: CanonMemberEvaluationContext): Promise<CanonMemberEvaluation> {
        const data = extractQueryFields(record);
        if (!data) {
            return nonFingerprintedResult('Draft');
        }
        if (data.Status === 'Pending') {
            return { ...nonFingerprintedResult('Proposed', data.ApprovedAt, data.ApprovedByUserID), IsFingerprinted: true, ApprovedFingerprint: data.ApprovedFingerprint };
        }
        if (data.Status === 'Rejected') {
            return { ...nonFingerprintedResult('Rejected', data.ApprovedAt, data.ApprovedByUserID), IsFingerprinted: true, ApprovedFingerprint: data.ApprovedFingerprint };
        }
        if (data.Status === 'Expired') {
            return { ...nonFingerprintedResult('Deprecated', data.ApprovedAt, data.ApprovedByUserID), IsFingerprinted: true, ApprovedFingerprint: data.ApprovedFingerprint };
        }
        if (data.Status !== 'Approved') {
            return { ...nonFingerprintedResult('Draft', data.ApprovedAt, data.ApprovedByUserID), IsFingerprinted: true, ApprovedFingerprint: data.ApprovedFingerprint };
        }

        if (data.FingerprintNotRecorded) {
            return approvedWithoutRecordedFingerprint(data.ApprovedAt, data.ApprovedByUserID);
        }
        const rows = ctx?.QueryRows ?? (data.ID ? QueryDefinitionRowsFromEngine(data.ID) : { SQLs: [], Parameters: [] });
        const currentFp = await ComputeQueryFingerprintAsync(data.Definition, rows);
        const approvalState = ApprovalStateOf({ Status: data.Status, ApprovedFingerprint: data.ApprovedFingerprint }, currentFp);
        return fingerprintedResult(
            this.EntityName,
            data.Name,
            approvalState,
            data.ApprovedAt,
            data.ApprovedByUserID,
            data.ApprovedFingerprint,
            'Proposed',
        );
    }
}

function extractQueryFields(record: CanonMemberRecord): {
    ID: string | null;
    Name: string | null;
    Status: string | null;
    ApprovedFingerprint: string | null;
    FingerprintNotRecorded: boolean;
    ApprovedAt: Date | null;
    ApprovedByUserID: string | null;
    Definition: QueryDefinitionFields;
} | null {
    if (record instanceof MJQueryEntity) {
        return {
            ID: record.ID ?? null,
            Name: record.Name ?? null,
            Status: record.Status ?? null,
            ApprovedFingerprint: record.ApprovedFingerprint ?? null,
            FingerprintNotRecorded: IsApprovedFingerprintMissing(record.ApprovedFingerprint),
            ApprovedAt: record.ApprovedAt ?? null,
            ApprovedByUserID: record.ApprovedByUserID ?? null,
            Definition: {
                SQL: record.SQL,
                UsesTemplate: record.UsesTemplate,
                ExternalDataSourceID: record.ExternalDataSourceID,
            },
        };
    }
    if (record instanceof BaseEntity || record instanceof EntityAlternateBaseViewInfo) {
        return null;
    }
    return {
        ID: readString(record, 'ID'),
        Name: readString(record, 'Name'),
        Status: readString(record, 'Status'),
        ApprovedFingerprint: readString(record, 'ApprovedFingerprint'),
        FingerprintNotRecorded: bagFingerprintNotRecorded(record),
        ApprovedAt: readDate(record, 'ApprovedAt'),
        ApprovedByUserID: readString(record, 'ApprovedByUserID'),
        Definition: {
            SQL: readString(record, 'SQL'),
            UsesTemplate: record['UsesTemplate'] == null ? null : readBoolean(record, 'UsesTemplate'),
            ExternalDataSourceID: readString(record, 'ExternalDataSourceID'),
        },
    };
}

/**
 * Canon member adapter for `MJ: Components` (fingerprinted via `ComputeComponentFingerprintAsync`).
 */
@RegisterClass(BaseCanonMemberAdapter, 'MJ: Components')
export class ComponentCanonMemberAdapter extends BaseCanonMemberAdapter {
    public get EntityName(): string {
        return 'MJ: Components';
    }

    public override get IsFingerprinted(): boolean {
        return true;
    }

    public override get RequiredFields(): readonly string[] {
        return ['Name', 'Title', 'Status', 'ApprovalStatus', 'ApprovedFingerprint', 'ApprovedAt', 'ApprovedByUserID', 'Specification', 'Version'];
    }

    public override async Evaluate(record: CanonMemberRecord): Promise<CanonMemberEvaluation> {
        const data = extractComponentFields(record);
        if (!data) {
            return nonFingerprintedResult('Draft');
        }
        if (data.Status === 'Deprecated') {
            return { ...nonFingerprintedResult('Deprecated', data.ApprovedAt, data.ApprovedByUserID), IsFingerprinted: true, ApprovedFingerprint: data.ApprovedFingerprint };
        }
        if (data.ApprovalStatus === 'Rejected') {
            return { ...nonFingerprintedResult('Rejected', data.ApprovedAt, data.ApprovedByUserID), IsFingerprinted: true, ApprovedFingerprint: data.ApprovedFingerprint };
        }
        if (data.Status === 'Draft') {
            return { ...nonFingerprintedResult('Draft', data.ApprovedAt, data.ApprovedByUserID), IsFingerprinted: true, ApprovedFingerprint: data.ApprovedFingerprint };
        }
        if (data.ApprovalStatus === 'Pending') {
            return { ...nonFingerprintedResult('Proposed', data.ApprovedAt, data.ApprovedByUserID), IsFingerprinted: true, ApprovedFingerprint: data.ApprovedFingerprint };
        }
        if (data.ApprovalStatus !== 'Approved') {
            return { ...nonFingerprintedResult('Draft', data.ApprovedAt, data.ApprovedByUserID), IsFingerprinted: true, ApprovedFingerprint: data.ApprovedFingerprint };
        }

        if (data.FingerprintNotRecorded) {
            return approvedWithoutRecordedFingerprint(data.ApprovedAt, data.ApprovedByUserID);
        }
        const currentFp = await ComputeComponentFingerprintAsync(data.Definition);
        const approvalState = ApprovalStateOf({ Status: data.ApprovalStatus, ApprovedFingerprint: data.ApprovedFingerprint }, currentFp);
        return fingerprintedResult(
            this.EntityName,
            data.Label,
            approvalState,
            data.ApprovedAt,
            data.ApprovedByUserID,
            data.ApprovedFingerprint,
            'Proposed',
        );
    }
}

function extractComponentFields(record: CanonMemberRecord): {
    Label: string | null;
    Status: MJComponentEntity['Status'];
    ApprovalStatus: MJComponentEntity['ApprovalStatus'] | null;
    ApprovedFingerprint: string | null;
    FingerprintNotRecorded: boolean;
    ApprovedAt: Date | null;
    ApprovedByUserID: string | null;
    Definition: ComponentDefinitionFields;
} | null {
    if (record instanceof MJComponentEntity) {
        return {
            Label: record.Title || record.Name || null,
            Status: record.Status ?? null,
            ApprovalStatus: record.ApprovalStatus ?? null,
            ApprovedFingerprint: record.ApprovedFingerprint ?? null,
            FingerprintNotRecorded: IsApprovedFingerprintMissing(record.ApprovedFingerprint),
            ApprovedAt: record.ApprovedAt ?? null,
            ApprovedByUserID: record.ApprovedByUserID ?? null,
            Definition: {
                Specification: record.Specification ?? '',
                Version: record.Version ?? '',
            },
        };
    }
    if (record instanceof BaseEntity || record instanceof EntityAlternateBaseViewInfo) {
        return null;
    }
    const statusRaw = readString(record, 'Status');
    const status: MJComponentEntity['Status'] =
        statusRaw === 'Draft' || statusRaw === 'Published' || statusRaw === 'Deprecated' ? statusRaw : null;
    const approvalRaw = readString(record, 'ApprovalStatus');
    const approvalStatus: MJComponentEntity['ApprovalStatus'] | null =
        approvalRaw === 'Approved' || approvalRaw === 'Pending' || approvalRaw === 'Rejected' ? approvalRaw : null;
    return {
        Label: readString(record, 'Title') ?? readString(record, 'Name'),
        Status: status,
        ApprovalStatus: approvalStatus,
        ApprovedFingerprint: readString(record, 'ApprovedFingerprint'),
        FingerprintNotRecorded: bagFingerprintNotRecorded(record),
        ApprovedAt: readDate(record, 'ApprovedAt'),
        ApprovedByUserID: readString(record, 'ApprovedByUserID'),
        Definition: {
            Specification: readString(record, 'Specification') ?? '',
            Version: readString(record, 'Version') ?? '',
        },
    };
}

/**
 * Canon member adapter for `MJ: User Views` (fingerprinted via `ComputeUserViewFingerprintAsync`).
 */
@RegisterClass(BaseCanonMemberAdapter, 'MJ: User Views')
export class UserViewCanonMemberAdapter extends BaseCanonMemberAdapter {
    public get EntityName(): string {
        return 'MJ: User Views';
    }

    public override get IsFingerprinted(): boolean {
        return true;
    }

    public override get RequiredFields(): readonly string[] {
        return [
            'Name',
            'ApprovalStatus',
            'ApprovedFingerprint',
            'ApprovedAt',
            'ApprovedByUserID',
            'EntityID',
            'WhereClause',
            'CustomWhereClause',
            'SmartFilterWhereClause',
            'Properties',
            'DisplayState',
        ];
    }

    public override async Evaluate(record: CanonMemberRecord): Promise<CanonMemberEvaluation> {
        const data = extractUserViewFields(record);
        if (!data) {
            return nonFingerprintedResult('Draft');
        }
        if (data.ApprovalStatus === 'Pending') {
            return { ...nonFingerprintedResult('Proposed', data.ApprovedAt, data.ApprovedByUserID), IsFingerprinted: true, ApprovedFingerprint: data.ApprovedFingerprint };
        }
        if (data.ApprovalStatus === 'Rejected') {
            return { ...nonFingerprintedResult('Rejected', data.ApprovedAt, data.ApprovedByUserID), IsFingerprinted: true, ApprovedFingerprint: data.ApprovedFingerprint };
        }
        if (data.ApprovalStatus !== 'Approved') {
            return { ...nonFingerprintedResult('Draft', data.ApprovedAt, data.ApprovedByUserID), IsFingerprinted: true, ApprovedFingerprint: data.ApprovedFingerprint };
        }

        if (data.FingerprintNotRecorded) {
            return approvedWithoutRecordedFingerprint(data.ApprovedAt, data.ApprovedByUserID);
        }
        const currentFp = await ComputeUserViewFingerprintAsync(data.Definition);
        const approvalState = ApprovalStateOf({ Status: data.ApprovalStatus, ApprovedFingerprint: data.ApprovedFingerprint }, currentFp);
        return fingerprintedResult(
            this.EntityName,
            data.Name,
            approvalState,
            data.ApprovedAt,
            data.ApprovedByUserID,
            data.ApprovedFingerprint,
            'Proposed',
        );
    }
}

function extractUserViewFields(record: CanonMemberRecord): {
    Name: string | null;
    ApprovalStatus: MJUserViewEntity['ApprovalStatus'] | null;
    ApprovedFingerprint: string | null;
    FingerprintNotRecorded: boolean;
    ApprovedAt: Date | null;
    ApprovedByUserID: string | null;
    Definition: UserViewDefinitionFields;
} | null {
    if (record instanceof MJUserViewEntity) {
        return {
            Name: record.Name ?? null,
            ApprovalStatus: record.ApprovalStatus ?? null,
            ApprovedFingerprint: record.ApprovedFingerprint ?? null,
            FingerprintNotRecorded: IsApprovedFingerprintMissing(record.ApprovedFingerprint),
            ApprovedAt: record.ApprovedAt ?? null,
            ApprovedByUserID: record.ApprovedByUserID ?? null,
            Definition: {
                EntityID: record.EntityID,
                WhereClause: record.WhereClause,
                CustomWhereClause: record.CustomWhereClause,
                SmartFilterWhereClause: record.SmartFilterWhereClause,
                Properties: record.Properties,
                AlternateBaseView: ExtractAlternateBaseViewFromDisplayState(record.DisplayState) ?? null,
            },
        };
    }
    if (record instanceof BaseEntity || record instanceof EntityAlternateBaseViewInfo) {
        return null;
    }
    const approvalRaw = readString(record, 'ApprovalStatus');
    const approvalStatus: MJUserViewEntity['ApprovalStatus'] | null =
        approvalRaw === 'Approved' || approvalRaw === 'Pending' || approvalRaw === 'Rejected' ? approvalRaw : null;
    const explicitAlt = readString(record, 'AlternateBaseView');
    const extractedAlt = explicitAlt ?? ExtractAlternateBaseViewFromDisplayState(record['DisplayState']) ?? null;
    return {
        Name: readString(record, 'Name'),
        ApprovalStatus: approvalStatus,
        ApprovedFingerprint: readString(record, 'ApprovedFingerprint'),
        FingerprintNotRecorded: bagFingerprintNotRecorded(record),
        ApprovedAt: readDate(record, 'ApprovedAt'),
        ApprovedByUserID: readString(record, 'ApprovedByUserID'),
        Definition: {
            EntityID: readString(record, 'EntityID') ?? '',
            WhereClause: readString(record, 'WhereClause'),
            CustomWhereClause: readBoolean(record, 'CustomWhereClause'),
            SmartFilterWhereClause: readString(record, 'SmartFilterWhereClause'),
            Properties: readString(record, 'Properties'),
            AlternateBaseView: extractedAlt,
        },
    };
}

/**
 * Canon member adapter for `MJ: Dashboards` (fingerprinted via `ComputeDashboardFingerprintAsync`).
 */
@RegisterClass(BaseCanonMemberAdapter, 'MJ: Dashboards')
export class DashboardCanonMemberAdapter extends BaseCanonMemberAdapter {
    public get EntityName(): string {
        return 'MJ: Dashboards';
    }

    public override get IsFingerprinted(): boolean {
        return true;
    }

    public override get RequiredFields(): readonly string[] {
        return ['Name', 'ApprovalStatus', 'ApprovedFingerprint', 'ApprovedAt', 'ApprovedByUserID', 'Type', 'UIConfigDetails', 'Code', 'DriverClass'];
    }

    public override async Evaluate(record: CanonMemberRecord): Promise<CanonMemberEvaluation> {
        const data = extractDashboardFields(record);
        if (!data) {
            return nonFingerprintedResult('Draft');
        }
        if (data.ApprovalStatus === 'Pending') {
            return { ...nonFingerprintedResult('Proposed', data.ApprovedAt, data.ApprovedByUserID), IsFingerprinted: true, ApprovedFingerprint: data.ApprovedFingerprint };
        }
        if (data.ApprovalStatus === 'Rejected') {
            return { ...nonFingerprintedResult('Rejected', data.ApprovedAt, data.ApprovedByUserID), IsFingerprinted: true, ApprovedFingerprint: data.ApprovedFingerprint };
        }
        if (data.ApprovalStatus !== 'Approved') {
            return { ...nonFingerprintedResult('Draft', data.ApprovedAt, data.ApprovedByUserID), IsFingerprinted: true, ApprovedFingerprint: data.ApprovedFingerprint };
        }

        if (data.FingerprintNotRecorded) {
            return approvedWithoutRecordedFingerprint(data.ApprovedAt, data.ApprovedByUserID);
        }
        const currentFp = await ComputeDashboardFingerprintAsync(data.Definition);
        const approvalState = ApprovalStateOf({ Status: data.ApprovalStatus, ApprovedFingerprint: data.ApprovedFingerprint }, currentFp);
        return fingerprintedResult(
            this.EntityName,
            data.Name,
            approvalState,
            data.ApprovedAt,
            data.ApprovedByUserID,
            data.ApprovedFingerprint,
            'Proposed',
        );
    }
}

function extractDashboardFields(record: CanonMemberRecord): {
    Name: string | null;
    ApprovalStatus: MJDashboardEntity['ApprovalStatus'] | null;
    ApprovedFingerprint: string | null;
    FingerprintNotRecorded: boolean;
    ApprovedAt: Date | null;
    ApprovedByUserID: string | null;
    Definition: DashboardDefinitionFields;
} | null {
    if (record instanceof MJDashboardEntity) {
        return {
            Name: record.Name ?? null,
            ApprovalStatus: record.ApprovalStatus ?? null,
            ApprovedFingerprint: record.ApprovedFingerprint ?? null,
            FingerprintNotRecorded: IsApprovedFingerprintMissing(record.ApprovedFingerprint),
            ApprovedAt: record.ApprovedAt ?? null,
            ApprovedByUserID: record.ApprovedByUserID ?? null,
            Definition: {
                Type: record.Type,
                UIConfigDetails: record.UIConfigDetails,
                Code: record.Code,
                DriverClass: record.DriverClass,
            },
        };
    }
    if (record instanceof BaseEntity || record instanceof EntityAlternateBaseViewInfo) {
        return null;
    }
    const approvalRaw = readString(record, 'ApprovalStatus');
    const approvalStatus: MJDashboardEntity['ApprovalStatus'] | null =
        approvalRaw === 'Approved' || approvalRaw === 'Pending' || approvalRaw === 'Rejected' ? approvalRaw : null;
    const typeRaw = readString(record, 'Type');
    const dashboardType: MJDashboardEntity['Type'] =
        typeRaw === 'Code' || typeRaw === 'Config' || typeRaw === 'Dynamic Code' ? typeRaw : 'Config';
    return {
        Name: readString(record, 'Name'),
        ApprovalStatus: approvalStatus,
        ApprovedFingerprint: readString(record, 'ApprovedFingerprint'),
        FingerprintNotRecorded: bagFingerprintNotRecorded(record),
        ApprovedAt: readDate(record, 'ApprovedAt'),
        ApprovedByUserID: readString(record, 'ApprovedByUserID'),
        Definition: {
            Type: dashboardType,
            UIConfigDetails: readString(record, 'UIConfigDetails') ?? '',
            Code: readString(record, 'Code'),
            DriverClass: readString(record, 'DriverClass'),
        },
    };
}

// -----------------------------------------------------------------------------
// 5–11: Non-Fingerprinted Canon Member Adapters
// -----------------------------------------------------------------------------

/**
 * Minimal fields needed by {@link IsGeneratedOrRuntimeAction} (Decision D53).
 */
export interface ActionGenerationFields {
    readonly Type?: MJActionEntity['Type'] | string | null;
    readonly Code?: string | null;
    readonly RuntimeActionConfiguration?: string | null;
}

/**
 * Decision D53: single authoritative test for whether an `MJ: Actions` record counts as a
 * generated/runtime action whose code requires explicit `CodeApprovalStatus === 'Approved'`
 * before it can become a Canon member.
 *
 * Returns `true` when `Type` is `'Generated'` or `'Runtime'`, OR when the action carries
 * stored generated `Code` or a `RuntimeActionConfiguration`. Flipping `Type` to `'Custom'`
 * on an action that carries generated code or a runtime configuration never confers approval.
 */
export function IsGeneratedOrRuntimeAction(action: ActionGenerationFields): boolean {
    if (action.Type === 'Generated' || action.Type === 'Runtime') {
        return true;
    }
    if (typeof action.Code === 'string' && action.Code.trim().length > 0) {
        return true;
    }
    if (typeof action.RuntimeActionConfiguration === 'string' && action.RuntimeActionConfiguration.trim().length > 0) {
        return true;
    }
    return false;
}

/**
 * Canon member adapter for `MJ: Actions` (`Status` + `Type` + `Code` + `RuntimeActionConfiguration` + `CodeApprovalStatus`).
 *
 * Per Decision D53:
 * - Hand-written `Custom` actions (no stored `Code` and no `RuntimeActionConfiguration`) are
 *   `Approved` when `Status === 'Active'`.
 * - Generated/runtime actions (per {@link IsGeneratedOrRuntimeAction}) are `Approved` ONLY when
 *   `Status === 'Active'` AND `CodeApprovalStatus === 'Approved'`, regardless of `Type`.
 */
@RegisterClass(BaseCanonMemberAdapter, 'MJ: Actions')
export class ActionCanonMemberAdapter extends BaseCanonMemberAdapter {
    public get EntityName(): string {
        return 'MJ: Actions';
    }

    public override get RequiredFields(): readonly string[] {
        return [
            'Status',
            'Type',
            'Code',
            'RuntimeActionConfiguration',
            'CodeApprovalStatus',
            'CodeApprovedAt',
            'CodeApprovedByUserID',
        ];
    }

    public override async Evaluate(record: CanonMemberRecord): Promise<CanonMemberEvaluation> {
        let status: string | null = null;
        let actionType: string | null = null;
        let code: string | null = null;
        let runtimeConfig: string | null = null;
        let codeApproval: string | null = null;
        let approvedAt: Date | null = null;
        let approvedBy: string | null = null;
        let missingRequiredCodeField = false;

        if (record instanceof MJActionEntity) {
            status = record.Status ?? null;
            actionType = record.Type ?? null;
            code = record.Code ?? null;
            runtimeConfig = record.RuntimeActionConfiguration ?? null;
            codeApproval = record.CodeApprovalStatus ?? null;
            approvedAt = record.CodeApprovedAt ?? null;
            approvedBy = record.CodeApprovedByUserID ?? null;
        } else if (!(record instanceof BaseEntity) && !(record instanceof EntityAlternateBaseViewInfo)) {
            // Finding 52: fail closed when FLS omits required code/config/approval keys from the snapshot
            // row (absent key !== explicit null). A reader denied `Code` or `RuntimeActionConfiguration`
            // must never see an unapproved code-bearing action evaluate as `Approved`.
            const hasKey = (k: string): boolean => Object.prototype.hasOwnProperty.call(record, k);
            if (!hasKey('Status') || !hasKey('Type') || !hasKey('Code') || !hasKey('RuntimeActionConfiguration') || !hasKey('CodeApprovalStatus')) {
                missingRequiredCodeField = true;
            }
            status = readString(record, 'Status');
            actionType = readString(record, 'Type');
            code = readString(record, 'Code');
            runtimeConfig = readString(record, 'RuntimeActionConfiguration');
            codeApproval = readString(record, 'CodeApprovalStatus');
            approvedAt = readDate(record, 'CodeApprovedAt');
            approvedBy = readString(record, 'CodeApprovedByUserID');
        }

        if (status === 'Disabled') {
            return nonFingerprintedResult('Deprecated', approvedAt, approvedBy);
        }
        if (status === 'Pending') {
            return nonFingerprintedResult('Proposed', approvedAt, approvedBy);
        }
        if (status !== 'Active') {
            return nonFingerprintedResult('Draft', approvedAt, approvedBy);
        }
        if (missingRequiredCodeField) {
            return nonFingerprintedResult('Proposed', approvedAt, approvedBy);
        }
        const isGenerated = IsGeneratedOrRuntimeAction({
            Type: actionType,
            Code: code,
            RuntimeActionConfiguration: runtimeConfig,
        });
        // Decision D53: a hand-written Custom action (not generated, no stored Code, no RuntimeActionConfiguration)
        // is a Canon member whenever Status === 'Active'.
        if (!isGenerated && actionType === 'Custom') {
            return nonFingerprintedResult('Approved', approvedAt, approvedBy);
        }
        if (codeApproval === 'Approved') {
            return nonFingerprintedResult('Approved', approvedAt, approvedBy);
        }
        if (codeApproval === 'Rejected') {
            return nonFingerprintedResult('Rejected', approvedAt, approvedBy);
        }
        if (codeApproval === 'Pending') {
            return nonFingerprintedResult('Proposed', approvedAt, approvedBy);
        }
        return nonFingerprintedResult('Draft', approvedAt, approvedBy);
    }
}

/**
 * Canon member adapter for `MJ: AI Skills` (`Status`: Active / Pending / Deprecated).
 */
@RegisterClass(BaseCanonMemberAdapter, 'MJ: AI Skills')
export class AISkillCanonMemberAdapter extends BaseCanonMemberAdapter {
    public get EntityName(): string {
        return 'MJ: AI Skills';
    }

    public override get RequiredFields(): readonly string[] {
        return ['Status', 'CanonApprovedAt', 'CanonApprovedByUserID'];
    }

    public override async Evaluate(record: CanonMemberRecord): Promise<CanonMemberEvaluation> {
        let status: string | null = null;
        let approvedAt: Date | null = null;
        let approvedBy: string | null = null;

        if (record instanceof MJAISkillEntity) {
            status = record.Status ?? null;
            approvedAt = record.CanonApprovedAt ?? null;
            approvedBy = record.CanonApprovedByUserID ?? null;
        } else if (!(record instanceof BaseEntity) && !(record instanceof EntityAlternateBaseViewInfo)) {
            status = readString(record, 'Status');
            approvedAt = readDate(record, 'CanonApprovedAt');
            approvedBy = readString(record, 'CanonApprovedByUserID');
        }

        switch (status) {
            case 'Active':
                return nonFingerprintedResult('Approved', approvedAt, approvedBy);
            case 'Pending':
                return nonFingerprintedResult('Proposed', approvedAt, approvedBy);
            case 'Deprecated':
                return nonFingerprintedResult('Deprecated', approvedAt, approvedBy);
            default:
                return nonFingerprintedResult('Draft', approvedAt, approvedBy);
        }
    }
}

/**
 * Canon member adapter for `MJ: Entity Alternate Base Views` (`Status`: Active / Deprecated / Disabled).
 */
@RegisterClass(BaseCanonMemberAdapter, 'MJ: Entity Alternate Base Views')
export class AlternateBaseViewCanonMemberAdapter extends BaseCanonMemberAdapter {
    public get EntityName(): string {
        return 'MJ: Entity Alternate Base Views';
    }

    public override get RequiredFields(): readonly string[] {
        return ['Status'];
    }

    public override async Evaluate(record: CanonMemberRecord): Promise<CanonMemberEvaluation> {
        let status: string | null = null;

        if (record instanceof MJEntityAlternateBaseViewEntity || record instanceof EntityAlternateBaseViewInfo) {
            status = record.Status ?? null;
        } else if (!(record instanceof BaseEntity)) {
            status = readString(record, 'Status');
        }

        switch (status) {
            case 'Active':
                return nonFingerprintedResult('Approved');
            case 'Deprecated':
                return nonFingerprintedResult('Deprecated');
            case 'Disabled':
                return nonFingerprintedResult('Rejected');
            default:
                return nonFingerprintedResult('Draft');
        }
    }
}

/**
 * Canon member adapter for `MJ: Graph Concepts` (`Status`: Draft / Proposed / Provisional / Approved / Deprecated).
 */
@RegisterClass(BaseCanonMemberAdapter, 'MJ: Graph Concepts')
export class GraphConceptCanonMemberAdapter extends BaseCanonMemberAdapter {
    public get EntityName(): string {
        return 'MJ: Graph Concepts';
    }

    public override get RequiredFields(): readonly string[] {
        return ['Status', 'ApprovedAt', 'ApprovedByUserID'];
    }

    public override async Evaluate(record: CanonMemberRecord): Promise<CanonMemberEvaluation> {
        let status: string | null = null;
        let approvedAt: Date | null = null;
        let approvedBy: string | null = null;

        if (record instanceof MJGraphConceptEntity) {
            status = record.Status ?? null;
            approvedAt = record.ApprovedAt ?? null;
            approvedBy = record.ApprovedByUserID ?? null;
        } else if (!(record instanceof BaseEntity) && !(record instanceof EntityAlternateBaseViewInfo)) {
            status = readString(record, 'Status');
            approvedAt = readDate(record, 'ApprovedAt');
            approvedBy = readString(record, 'ApprovedByUserID');
        }

        switch (status) {
            case 'Approved':
                return nonFingerprintedResult('Approved', approvedAt, approvedBy);
            case 'Proposed':
            case 'Provisional':
                return nonFingerprintedResult('Proposed', approvedAt, approvedBy);
            case 'Deprecated':
                return nonFingerprintedResult('Deprecated', approvedAt, approvedBy);
            case 'Draft':
            default:
                return nonFingerprintedResult('Draft', approvedAt, approvedBy);
        }
    }
}

/**
 * Canon member adapter for `MJ: Graph Edges` (`Status`: Proposed / Provisional / Approved / Rejected).
 */
@RegisterClass(BaseCanonMemberAdapter, 'MJ: Graph Edges')
export class GraphEdgeCanonMemberAdapter extends BaseCanonMemberAdapter {
    public get EntityName(): string {
        return 'MJ: Graph Edges';
    }

    public override get RequiredFields(): readonly string[] {
        return ['Status', 'ApprovedAt', 'ApprovedByUserID'];
    }

    public override async Evaluate(record: CanonMemberRecord): Promise<CanonMemberEvaluation> {
        let status: string | null = null;
        let approvedAt: Date | null = null;
        let approvedBy: string | null = null;

        if (record instanceof MJGraphEdgeEntity) {
            status = record.Status ?? null;
            approvedAt = record.ApprovedAt ?? null;
            approvedBy = record.ApprovedByUserID ?? null;
        } else if (!(record instanceof BaseEntity) && !(record instanceof EntityAlternateBaseViewInfo)) {
            status = readString(record, 'Status');
            approvedAt = readDate(record, 'ApprovedAt');
            approvedBy = readString(record, 'ApprovedByUserID');
        }

        switch (status) {
            case 'Approved':
                return nonFingerprintedResult('Approved', approvedAt, approvedBy);
            case 'Proposed':
            case 'Provisional':
                return nonFingerprintedResult('Proposed', approvedAt, approvedBy);
            case 'Rejected':
                return nonFingerprintedResult('Rejected', approvedAt, approvedBy);
            default:
                return nonFingerprintedResult('Draft', approvedAt, approvedBy);
        }
    }
}

/**
 * Server-only `ServerOperationScopeManager` operation key authorizing transitions of `IsCanonical`
 * on `MJ: AI Agent Notes` prior to Wave 5's promotion path (D54).
 *
 * Client CRUD boundaries mask every outer scope; `MJAIAgentNoteEntityServer` refuses client writes
 * to `IsCanonical`, `CanonApprovedByUserID`, and `CanonApprovedAt` and stamps/clears the approval
 * metadata exclusively on the server.
 */
export const AI_AGENT_NOTE_CANON_PROMOTION_OPERATION = 'Canon.AIAgentNote.PromoteOrDemote';

/**
 * Server-only `ServerOperationScopeManager` operation key authorizing initial server stamping of
 * `OriginProposalID` on `MJ: AI Agent Notes` during proposal creation or settlement (Astra R5-H1 /
 * Opus R5-M6). Once stamped, `OriginProposalID` is immutable.
 */
export const AI_AGENT_NOTE_PROPOSAL_LINK_OPERATION = 'Canon.AIAgentNote.LinkProposal';

/**
 * Canon member adapter for `MJ: AI Agent Notes` (`Status`: Pending / Active / Provisional / Archived / Revoked,
 * plus governed canonical approval columns `IsCanonical`, `CanonApprovedByUserID`, `CanonApprovedAt`).
 *
 * State mapping (D54). A note is a Canon member only when it is flagged (`IsCanonical === true`):
 * - unflagged, whatever its `Status`                                          -> `'Draft'` (not a member)
 * - flagged, `Status === 'Active'`, with `CanonApprovedByUserID` and `CanonApprovedAt` -> `'Approved'`
 * - flagged, `Status === 'Active'` but missing the approver or the time         -> `'Proposed'`
 * - flagged, `Status === 'Pending' || Status === 'Provisional'`                 -> `'Proposed'`
 * - flagged, `Status === 'Archived'`                                            -> `'Deprecated'`
 * - flagged, `Status === 'Revoked'`                                             -> `'Rejected'`
 * - flagged, any other / unknown status                                         -> `'Draft'`
 */
@RegisterClass(BaseCanonMemberAdapter, 'MJ: AI Agent Notes')
export class AIAgentNoteCanonMemberAdapter extends BaseCanonMemberAdapter {
    public get EntityName(): string {
        return 'MJ: AI Agent Notes';
    }

    public override get RequiredFields(): readonly string[] {
        return ['Status', 'IsCanonical', 'CanonApprovedAt', 'CanonApprovedByUserID'];
    }

    public override async Evaluate(record: CanonMemberRecord): Promise<CanonMemberEvaluation> {
        return this.EvaluateSync(record);
    }

    /**
     * Synchronous evaluation for non-fingerprinted `MJ: AI Agent Notes` so both async selection
     * and synchronous prompt-formatting call sites share one single source of truth (D54).
     */
    public EvaluateSync(record: CanonMemberRecord): CanonMemberEvaluation {
        let status: string | null = null;
        let isCanonical = false;
        let approvedAt: Date | null = null;
        let approvedBy: string | null = null;

        if (record instanceof MJAIAgentNoteEntity) {
            status = record.Status ?? null;
            isCanonical = record.IsCanonical === true;
            approvedAt = record.CanonApprovedAt ?? null;
            approvedBy = record.CanonApprovedByUserID ?? null;
        } else if (!(record instanceof BaseEntity) && !(record instanceof EntityAlternateBaseViewInfo)) {
            status = readString(record, 'Status');
            isCanonical = readBoolean(record, 'IsCanonical') === true;
            approvedAt = readDate(record, 'CanonApprovedAt');
            approvedBy = readString(record, 'CanonApprovedByUserID');
        }

        if (!isCanonical) {
            // D54: an unflagged note is not a Canon member, whatever its status.
            return nonFingerprintedResult('Draft', approvedAt, approvedBy);
        }
        switch (status) {
            case 'Active':
                if (Boolean(approvedBy && approvedBy.trim().length > 0) && approvedAt != null) {
                    return nonFingerprintedResult('Approved', approvedAt, approvedBy);
                }
                return nonFingerprintedResult('Proposed', approvedAt, approvedBy);
            case 'Pending':
            case 'Provisional':
                return nonFingerprintedResult('Proposed', approvedAt, approvedBy);
            case 'Archived':
                return nonFingerprintedResult('Deprecated', approvedAt, approvedBy);
            case 'Revoked':
                return nonFingerprintedResult('Rejected', approvedAt, approvedBy);
            default:
                return nonFingerprintedResult('Draft', approvedAt, approvedBy);
        }
    }
}

/**
 * Canon member adapter for `MJ: AI Agent Examples` (`Status`: Pending / Active / Archived / Revoked).
 */
@RegisterClass(BaseCanonMemberAdapter, 'MJ: AI Agent Examples')
export class AIAgentExampleCanonMemberAdapter extends BaseCanonMemberAdapter {
    public get EntityName(): string {
        return 'MJ: AI Agent Examples';
    }

    public override get RequiredFields(): readonly string[] {
        return ['Status'];
    }

    public override async Evaluate(record: CanonMemberRecord): Promise<CanonMemberEvaluation> {
        let status: string | null = null;

        if (record instanceof MJAIAgentExampleEntity) {
            status = record.Status ?? null;
        } else if (!(record instanceof BaseEntity) && !(record instanceof EntityAlternateBaseViewInfo)) {
            status = readString(record, 'Status');
        }

        switch (status) {
            case 'Active':
                return nonFingerprintedResult('Approved');
            case 'Pending':
                return nonFingerprintedResult('Proposed');
            case 'Archived':
                return nonFingerprintedResult('Deprecated');
            case 'Revoked':
                return nonFingerprintedResult('Rejected');
            default:
                return nonFingerprintedResult('Draft');
        }
    }
}

/** All 11 built-in core F1 Canon member adapters, locked against external override. */
export const CORE_CANON_MEMBER_ADAPTERS: readonly CoreCanonMemberAdapterEntry[] = [
    { EntityName: 'MJ: Queries', AdapterClass: QueryCanonMemberAdapter },
    { EntityName: 'MJ: Components', AdapterClass: ComponentCanonMemberAdapter },
    { EntityName: 'MJ: User Views', AdapterClass: UserViewCanonMemberAdapter },
    { EntityName: 'MJ: Dashboards', AdapterClass: DashboardCanonMemberAdapter },
    { EntityName: 'MJ: Actions', AdapterClass: ActionCanonMemberAdapter },
    { EntityName: 'MJ: AI Skills', AdapterClass: AISkillCanonMemberAdapter },
    { EntityName: 'MJ: Entity Alternate Base Views', AdapterClass: AlternateBaseViewCanonMemberAdapter },
    { EntityName: 'MJ: Graph Concepts', AdapterClass: GraphConceptCanonMemberAdapter },
    { EntityName: 'MJ: Graph Edges', AdapterClass: GraphEdgeCanonMemberAdapter },
    { EntityName: 'MJ: AI Agent Notes', AdapterClass: AIAgentNoteCanonMemberAdapter },
    { EntityName: 'MJ: AI Agent Examples', AdapterClass: AIAgentExampleCanonMemberAdapter },
];

for (const entry of CORE_CANON_MEMBER_ADAPTERS) {
    MarkCoreCanonMemberAdapter(entry.AdapterClass, entry.EntityName);
}

/**
 * Tree-shaking retention anchor registering and locking all 11 built-in core
 * {@link BaseCanonMemberAdapter} subclasses in {@link CanonMemberAdapterRegistry}.
 */
export function LoadCoreCanonMemberAdapters(): void {
    void QueryCanonMemberAdapter;
    void ComponentCanonMemberAdapter;
    void UserViewCanonMemberAdapter;
    void DashboardCanonMemberAdapter;
    void ActionCanonMemberAdapter;
    void AISkillCanonMemberAdapter;
    void AlternateBaseViewCanonMemberAdapter;
    void GraphConceptCanonMemberAdapter;
    void GraphEdgeCanonMemberAdapter;
    void AIAgentNoteCanonMemberAdapter;
    void AIAgentExampleCanonMemberAdapter;
    CanonMemberAdapterRegistry.Instance.LockCoreAdapters(CORE_CANON_MEMBER_ADAPTERS);
}
