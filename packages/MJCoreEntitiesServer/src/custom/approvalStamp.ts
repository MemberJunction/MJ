/**
 * Server-side approval stamping for queries, user views, dashboards and components.
 *
 * Approving is a server act. A save that moves a record's status to Approved records the context
 * user as the approver, the time, and — once the definition is stored — the fingerprint of that
 * definition (`approvals.ts` in `@memberjunction/core-entities`). Values a client sends for those
 * three columns are never stored. Who may approve is whoever may update the record, unless the
 * caller passes an {@link ApproverRule} that narrows it (queries need the `Queries: Approve`
 * authorization).
 */
import { BaseEntity, BaseEntityResult, EntitySaveOptions, ServerOperationScopeManager } from '@memberjunction/core';
import type { UserInfo } from '@memberjunction/core';
import { UserCache } from '@memberjunction/generic-database-provider';
import { IsMetadataPushInProgress } from './seededMetadataPush';
import {
    CANON_RECORD_APPROVED_FINGERPRINT_OPERATION,
    IsApprovedFingerprintMissing,
    MarkFingerprintRecordedAfterApproval,
} from '@memberjunction/core-entities';

/** The approval columns every approvable entity carries. */
export interface ApprovalColumns {
    ApprovedByUserID: string | null;
    ApprovedAt: Date | null;
    ApprovedFingerprint: string | null;
}

/**
 * Who may approve, when that is narrower than whoever may update the record: a check of the
 * approving user, and the refusal a save gets when the check fails.
 */
export interface ApproverRule {
    CanApprove: (user: UserInfo) => boolean;
    Refusal: string;
}

/** The status column that carries the approval: `Status` on queries, `ApprovalStatus` on the others. */
export type ApprovalStatusField = 'Status' | 'ApprovalStatus';

/** The stored approval, as the database holds it. */
export type StoredApprovalRow = Partial<Record<ApprovalStatusField, string | null>> & {
    ApprovedByUserID: string | null;
    ApprovedAt: Date | string | null;
    ApprovedFingerprint: string | null;
};

/**
 * D55 / Finding 62: options allowing {@link ApplyApprovalRulesAsync} to detect a non-approving
 * definition edit against a stored `Approved` row lacking an `ApprovedFingerprint`, and record the
 * pre-write stored definition's marked fingerprint before the edit is persisted so the edited row
 * evaluates `Stale`.
 */
export interface PreEditFingerprintOptions<TStored extends StoredApprovalRow = StoredApprovalRow> {
    /** Extra definition/deriving columns to read alongside the approval columns from the database. */
    readonly StoredFields: ReadonlyArray<Extract<keyof TStored, string>>;
    /** True when the save changes or will derive/mutate any definition field compared to `stored`. */
    readonly HasDefinitionChange: (stored: TStored) => boolean;
    /** Computes the fingerprint of the pre-write stored definition from `stored` (and any child rows). */
    readonly ComputeStoredFingerprint: (stored: TStored) => Promise<string>;
}

/**
 * Applies the approval rules to a record about to be saved, and says whether this save approves it.
 *
 * - The save approves when the status becomes Approved and the stored status is not Approved (or
 *   the record is new). The approver is the context user and the time is now; the fingerprint is
 *   cleared until the caller stamps it from the definition as stored.
 * - On any other save the three columns keep their stored values (none on a create), so values a
 *   client sent are ignored. Moving away from Approved clears nothing: the approval stays as history
 *   and stops being current because the status is no longer Approved.
 * - Finding 62 (D55): on a non-approving save that changes a definition field of an `Approved`
 *   stored row with no fingerprint on record, first computes the marked fingerprint of the stored
 *   pre-write definition read from the database so the edited row evaluates `Stale`. Not inside a
 *   metadata push (`IsMetadataPushInProgress`): pushed content is seeded, not edited.
 * - Finding 70: the stored row is read as the system user, and a row missing a requested column
 *   (field security drops denied columns silently) refuses the save instead of reading as "none".
 *
 * The stored values are read from the database rather than the record's old values, which a client
 * can supply on an update.
 *
 * - With an `approverRule`, a save that would approve is refused unless the context user passes it.
 *   Only approving is checked: saving a draft, or editing a record already Approved, is left to the
 *   role permissions.
 *
 * @returns true when this save approves the record
 * @throws when the stored row cannot be read, when approving with no context user, or when the
 *   context user fails the `approverRule`
 */
export async function ApplyApprovalRulesAsync<TStored extends StoredApprovalRow = StoredApprovalRow>(
    record: BaseEntity & ApprovalColumns,
    statusField: ApprovalStatusField,
    newStatus: string | null,
    approverRule?: ApproverRule,
    preEditOptions?: PreEditFingerprintOptions<TStored>,
): Promise<boolean> {
    const stored = record.IsSaved
        ? await readStoredApproval<TStored>(record, statusField, preEditOptions?.StoredFields)
        : null;
    if (newStatus === 'Approved' && stored?.[statusField] !== 'Approved') {
        const user = record.ContextCurrentUser;
        if (!user?.ID) {
            throw new Error('Approving needs a context user: the approver is recorded from it.');
        }
        if (approverRule && !approverRule.CanApprove(user)) {
            throw new Error(approverRule.Refusal);
        }
        record.ApprovedByUserID = user.ID;
        record.ApprovedAt = new Date();
        record.ApprovedFingerprint = null;
        return true;
    }
    record.ApprovedByUserID = stored?.ApprovedByUserID ?? null;
    record.ApprovedAt = stored?.ApprovedAt ? new Date(stored.ApprovedAt) : null;
    if (
        stored &&
        stored[statusField] === 'Approved' &&
        IsApprovedFingerprintMissing(stored.ApprovedFingerprint) &&
        // A metadata push writes seeded content, not an edit: the run gate records the pushed definition.
        !IsMetadataPushInProgress() &&
        preEditOptions?.HasDefinitionChange(stored)
    ) {
        const preEditFingerprint = await preEditOptions.ComputeStoredFingerprint(stored);
        record.ApprovedFingerprint = MarkFingerprintRecordedAfterApproval(preEditFingerprint);
    } else {
        record.ApprovedFingerprint = stored?.ApprovedFingerprint ?? null;
    }
    return false;
}

/**
 * D55: records the fingerprint of an item that is Approved with none on record, taking the definition
 * as it is stored now as the approved one and marking the value as recorded after the fact.
 *
 * Only for an unedited, stored row, and only inside {@link CANON_RECORD_APPROVED_FINGERPRINT_OPERATION}
 * (a client save never reaches it). The stored row is read again first, so an item approved since, or
 * recorded by another evaluation, is left alone. The approver and the approval time are not touched,
 * so the write is not a new approval. `computeFingerprint` works from the record's stored definition;
 * `writeRow` writes the row without the server class's own approval rules, with the options given.
 *
 * Finding 74: the write is conditional. Between the read and the write, a client's child edit can
 * record the pre-edit fingerprint and then change the definition this computation reads. The save
 * therefore runs the provider's locked concurrency check against a baseline of "no fingerprint"
 * (`RecordedFingerprintWriteOptions`): it reads the stored `ApprovedFingerprint` under the save's own
 * row lock and refuses the write when one is on record by then, so a recorded value is never replaced.
 *
 * @returns true when the fingerprint was written
 */
export async function RecordMissingApprovedFingerprintAsync(
    record: BaseEntity & ApprovalColumns,
    statusField: ApprovalStatusField,
    computeFingerprint: () => Promise<string>,
    writeRow: (options: EntitySaveOptions) => Promise<boolean>,
): Promise<boolean> {
    if (!record.IsSaved || record.Dirty) {
        return false;
    }
    const scope = ServerOperationScopeManager.Instance;
    if (!scope.IsOperationActive([CANON_RECORD_APPROVED_FINGERPRINT_OPERATION], record.EntityInfo.Name, record.ContextCurrentUser)) {
        return false;
    }
    const stored = await readStoredApproval(record, statusField);
    if (stored[statusField] !== 'Approved' || !IsApprovedFingerprintMissing(stored.ApprovedFingerprint)) {
        return false;
    }
    record.ApprovedFingerprint = MarkFingerprintRecordedAfterApproval(await computeFingerprint());
    return writeRow(RecordedFingerprintWriteOptions());
}

/**
 * Save options for the D55 recording write (Finding 74): the provider's locked concurrency check in
 * `'enforce'` mode, with the baseline that no fingerprint is on record. The save reads the stored
 * `ApprovedFingerprint` under its own row lock and is refused when a fingerprint was recorded after
 * this recording read the row.
 */
export function RecordedFingerprintWriteOptions(): EntitySaveOptions {
    const options = new EntitySaveOptions();
    options.ConcurrencyCheck = 'enforce';
    options.ConcurrencyBaseline = { ApprovedFingerprint: null };
    return options;
}

/** A failed save (or delete) result for an operation refused before anything was written. */
export function ApprovalRefusalResult(record: BaseEntity, error: unknown, type?: BaseEntityResult['Type']): BaseEntityResult {
    const result = new BaseEntityResult();
    result.Success = false;
    result.Type = type ?? (record.IsSaved ? 'update' : 'create');
    result.Message = error instanceof Error ? error.message : String(error);
    result.StartedAt = new Date();
    result.EndedAt = new Date();
    return result;
}

/**
 * The user a stored approval or definition row is read as: the system user, so field security never
 * narrows the row (Finding 70); the given user only when no system user is loaded, in which case
 * {@link AssertStoredColumnsPresent} refuses a narrowed row.
 */
export function StoredRowReadUser(fallback: UserInfo | undefined): UserInfo | undefined {
    return UserCache.Instance?.GetSystemUser?.() ?? fallback;
}

/**
 * Throws when a stored row read with a field list lacks one of the requested columns. Field security
 * drops a denied column from the row silently, and a missing `ApprovedFingerprint` would then read as
 * "none on record" (Finding 70): a row that could not be read in full is never taken as read.
 */
export function AssertStoredColumnsPresent(row: object, fields: ReadonlyArray<string>, what: string): void {
    const absent = fields.filter(f => !Object.prototype.hasOwnProperty.call(row, f));
    if (absent.length > 0) {
        throw new Error(`Could not read the stored ${what}: column(s) ${absent.join(', ')} were not returned, so it cannot be checked.`);
    }
}

/**
 * Reads the stored status and approval columns (plus optional extra fields), bypassing every cache,
 * as the system user, and throws unless every requested column came back.
 */
async function readStoredApproval<TStored extends StoredApprovalRow = StoredApprovalRow>(
    record: BaseEntity,
    statusField: ApprovalStatusField,
    extraFields?: ReadonlyArray<string>,
): Promise<TStored> {
    const baseFields: string[] = [statusField, 'ApprovedByUserID', 'ApprovedAt', 'ApprovedFingerprint'];
    const fields = extraFields?.length ? Array.from(new Set([...baseFields, ...extraFields])) : baseFields;
    const what = `approval of ${record.EntityInfo.Name} ${record.PrimaryKey.ToString()}`;
    const result = await record.RunViewProviderToUse.RunView<TStored>({
        EntityName: record.EntityInfo.Name,
        ExtraFilter: record.PrimaryKey.ToWhereClause(),
        Fields: fields,
        ResultType: 'simple',
        BypassCache: true
    }, StoredRowReadUser(record.ContextCurrentUser));
    if (!result.Success || !result.Results?.length) {
        throw new Error(`Could not read the stored ${what}: ${result.ErrorMessage || 'record not found'}`);
    }
    const row = result.Results[0];
    AssertStoredColumnsPresent(row, fields, what);
    return row;
}
