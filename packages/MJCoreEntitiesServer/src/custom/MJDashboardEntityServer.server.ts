import { BaseEntity, EntitySaveOptions } from "@memberjunction/core";
import { RegisterClass } from "@memberjunction/global";
import { ComputeDashboardFingerprintAsync, MJDashboardEntityExtended, type MJDashboardEntity } from "@memberjunction/core-entities";
import { ApplyApprovalRulesAsync, ApprovalRefusalResult, RecordMissingApprovedFingerprintAsync, type StoredApprovalRow } from "./approvalStamp";

type StoredDashboardApproval = StoredApprovalRow & {
    Type?: MJDashboardEntity['Type'];
    UIConfigDetails?: string | null;
    Code?: string | null;
    DriverClass?: string | null;
};

/**
 * Server-side `MJ: Dashboards` entity.
 *
 * Approval (`ApprovalStatus`) is a server act: a save that moves it to Approved records the context
 * user, the time and the fingerprint of the dashboard's definition (type, configuration, code and
 * driver class); values a client sends for those columns are ignored (`ApplyApprovalRulesAsync`).
 * Who may approve is whoever may edit the dashboard.
 */
@RegisterClass(BaseEntity, 'MJ: Dashboards')
export class MJDashboardEntityServer extends MJDashboardEntityExtended {
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        try {
            // Nothing in this save derives the definition, so the fingerprint is stamped now and written with the row.
            const approving =
                !options?.ReplayOnly &&
                await ApplyApprovalRulesAsync<StoredDashboardApproval>(
                    this,
                    'ApprovalStatus',
                    this.ApprovalStatus,
                    undefined,
                    {
                        StoredFields: ['Type', 'UIConfigDetails', 'Code', 'DriverClass'],
                        HasDefinitionChange: (stored) =>
                            this.Type !== stored.Type ||
                            (this.UIConfigDetails ?? '') !== (stored.UIConfigDetails ?? '') ||
                            (this.Code ?? '') !== (stored.Code ?? '') ||
                            (this.DriverClass ?? '') !== (stored.DriverClass ?? ''),
                        ComputeStoredFingerprint: (stored) =>
                            ComputeDashboardFingerprintAsync({
                                Type: stored.Type ?? 'Config',
                                UIConfigDetails: stored.UIConfigDetails ?? '',
                                Code: stored.Code ?? null,
                                DriverClass: stored.DriverClass ?? null,
                            }),
                    },
                );
            if (approving) {
                this.ApprovedFingerprint = await ComputeDashboardFingerprintAsync(this);
            }
        } catch (e) {
            this.RegisterResultHistoryEntry(ApprovalRefusalResult(this, e));
            return false;
        }
        return super.Save(options);
    }

    /**
     * D55: records the fingerprint of this dashboard when it is Approved with none on record (see
     * `RecordMissingApprovedFingerprintAsync`). Writes the row directly, without the approval rules in
     * {@link Save}, which keep every client-sent fingerprint out.
     */
    public async RecordMissingApprovedFingerprintAsync(): Promise<boolean> {
        return RecordMissingApprovedFingerprintAsync(this, 'ApprovalStatus', () => ComputeDashboardFingerprintAsync(this), (writeOptions) => super.Save(writeOptions));
    }
}
