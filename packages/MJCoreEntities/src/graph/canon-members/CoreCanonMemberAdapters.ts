import { BaseEntity, EntityAlternateBaseViewInfo, ExtractAlternateBaseViewFromDisplayState } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import {
    ApprovalStateOf,
    ComputeComponentFingerprintAsync,
    ComputeDashboardFingerprintAsync,
    ComputeQueryFingerprintAsync,
    ComputeUserViewFingerprintAsync,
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
    type CanonMemberRecord,
    type CanonState,
} from './BaseCanonMemberAdapter';
import { CanonMemberAdapterRegistry, type CoreCanonMemberAdapterEntry } from './CanonMemberAdapterRegistry';

function readString(row: Readonly<Record<string, unknown>>, key: string): string | null {
    const val = row[key];
    return typeof val === 'string' ? val : null;
}

function readBoolean(row: Readonly<Record<string, unknown>>, key: string): boolean {
    const val = row[key];
    return typeof val === 'boolean' ? val : Boolean(val);
}

function readDate(row: Readonly<Record<string, unknown>>, key: string): Date | null {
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
    ApprovedAt: Date | null;
    ApprovedByUserID: string | null;
    Definition: UserViewDefinitionFields;
} | null {
    if (record instanceof MJUserViewEntity) {
        return {
            Name: record.Name ?? null,
            ApprovalStatus: record.ApprovalStatus ?? null,
            ApprovedFingerprint: record.ApprovedFingerprint ?? null,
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
    ApprovedAt: Date | null;
    ApprovedByUserID: string | null;
    Definition: DashboardDefinitionFields;
} | null {
    if (record instanceof MJDashboardEntity) {
        return {
            Name: record.Name ?? null,
            ApprovalStatus: record.ApprovalStatus ?? null,
            ApprovedFingerprint: record.ApprovedFingerprint ?? null,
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
 * Canon member adapter for `MJ: Actions` (`Status` + `Type` + `CodeApprovalStatus`).
 */
@RegisterClass(BaseCanonMemberAdapter, 'MJ: Actions')
export class ActionCanonMemberAdapter extends BaseCanonMemberAdapter {
    public get EntityName(): string {
        return 'MJ: Actions';
    }

    public override get RequiredFields(): readonly string[] {
        return ['Status', 'Type', 'CodeApprovalStatus', 'CodeApprovedAt', 'CodeApprovedByUserID'];
    }

    public override async Evaluate(record: CanonMemberRecord): Promise<CanonMemberEvaluation> {
        let status: string | null = null;
        let actionType: string | null = null;
        let codeApproval: string | null = null;
        let approvedAt: Date | null = null;
        let approvedBy: string | null = null;

        if (record instanceof MJActionEntity) {
            status = record.Status ?? null;
            actionType = record.Type ?? null;
            codeApproval = record.CodeApprovalStatus ?? null;
            approvedAt = record.CodeApprovedAt ?? null;
            approvedBy = record.CodeApprovedByUserID ?? null;
        } else if (!(record instanceof BaseEntity) && !(record instanceof EntityAlternateBaseViewInfo)) {
            status = readString(record, 'Status');
            actionType = readString(record, 'Type');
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
        if (actionType === 'Custom') {
            return nonFingerprintedResult(codeApproval === 'Rejected' ? 'Rejected' : 'Approved', approvedAt, approvedBy);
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
 * Canon member adapter for `MJ: AI Agent Notes` (`Status`: Pending / Active / Provisional / Archived / Revoked).
 */
@RegisterClass(BaseCanonMemberAdapter, 'MJ: AI Agent Notes')
export class AIAgentNoteCanonMemberAdapter extends BaseCanonMemberAdapter {
    public get EntityName(): string {
        return 'MJ: AI Agent Notes';
    }

    public override get RequiredFields(): readonly string[] {
        return ['Status', 'CanonApprovedAt', 'CanonApprovedByUserID'];
    }

    public override async Evaluate(record: CanonMemberRecord): Promise<CanonMemberEvaluation> {
        let status: string | null = null;
        let approvedAt: Date | null = null;
        let approvedBy: string | null = null;

        if (record instanceof MJAIAgentNoteEntity) {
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
