import {
    BaseEntity,
    DatabaseProviderBase,
    EntityInfo,
    EntitySaveOptions,
    EntityDeleteOptions,
    IEntityDataProvider,
    LogError,
    Metadata,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
} from "@memberjunction/core";
import {
    MJRemoteOperationEntity,
    MJRemoteOperationEntity_RemoteOperationLibrary,
} from "@memberjunction/core-entities";
import { EscapeSQLString, RegisterClass, UUIDsEqual } from "@memberjunction/global";
import { AIEngine } from "@memberjunction/aiengine";
import { AIPromptRunner } from "@memberjunction/ai-prompts";
import { AIPromptParams } from "@memberjunction/ai-core-plus";
import { DocumentationEngine, MJLibraryEntityExtended, MJLibraryItemEntityExtended } from "@memberjunction/doc-utils";
import {
    CallerIsOwner,
    OwnerOnlyRecordLabel,
    OwnerOnlyRefusal,
    RecordOwnerOnlyRefusal,
} from "./ownerOnlyWrites";
import { IsMetadataPushInProgress } from "./seededMetadataPush";

type RemoteOpCodeApprovalStatus = MJRemoteOperationEntity['CodeApprovalStatus'];

interface StoredRemoteOperationGovernanceState {
    GenerationType: MJRemoteOperationEntity['GenerationType'] | null;
    Code: string | null;
    Libraries: string | null;
    CodeApprovalStatus: RemoteOpCodeApprovalStatus | null;
    CodeApprovedByUserID: string | null;
    CodeApprovedAt: Date | string | null;
    OperatorExposureOverride: MJRemoteOperationEntity['OperatorExposureOverride'] | null;
    OperatorIsInvokableOverride: boolean | null;
    OperatorMaxCallsPerMinuteOverride: number | null;
}

/** The shape `GenerateCode()` returns — the AI-authored body + its explanation + the libraries it declared. */
interface RemoteOperationGeneratedCode {
    Success: boolean;
    Code: string;
    Comments: string;
    Libraries: MJRemoteOperationEntity_RemoteOperationLibrary[];
}

const REMOTE_OP_OWNER_ONLY_LABEL: OwnerOnlyRecordLabel = {
    WithArticle: 'a remote operation code or governance definition',
    Consequence:
        'Remote operations define executable server handlers, code approval state, API scopes, external exposure tiers, and operator overrides.',
};

/** Fields whose modification requires Owner privileges. */
const OWNER_ONLY_FIELDS: ReadonlyArray<string> = [
    'Code',
    'Libraries',
    'CodeApprovalStatus',
    'CodeApprovedByUserID',
    'CodeApprovedAt',
    'GenerationType',
    'CodeLocked',
    'Status',
    'RequiredScope',
    'RequiresSystemUser',
    'ExposureTier',
    'ApplicationID',
    'AuthorizationID',
    'AllowedPrincipalClasses',
    'SideEffectClass',
    'MaxCallsPerMinute',
    'MaxInputBytes',
    'DefaultAuditLevel',
    'TimeoutMS',
    'MaxConcurrency',
    'OperatorExposureOverride',
    'OperatorIsInvokableOverride',
    'OperatorMaxCallsPerMinuteOverride',
];

/** Fields whose change invalidates prior code approval and counts as code/security authorship. */
const CODE_APPROVAL_RELEVANT_FIELDS: ReadonlyArray<string> = [
    'Code',
    'Libraries',
    'Description',
    'GenerationType',
    'RequiredScope',
    'RequiresSystemUser',
    'ExposureTier',
    'AllowedPrincipalClasses',
    'AuthorizationID',
    'InputTypeDefinition',
    'OutputTypeDefinition',
];

const CODE_APPROVAL_RELEVANT_FIELD_SET: ReadonlySet<string> = new Set(
    CODE_APPROVAL_RELEVANT_FIELDS.map((f) => f.toLowerCase()),
);

/** Canonical case-sensitive governance enum values (enforces SQL Server / PostgreSQL casing parity). */
const CANONICAL_EXPOSURE_TIERS: ReadonlySet<string> = new Set([
    'Internal',
    'AuthenticatedExternal',
    'PublicAnonymous',
]);
const CANONICAL_SIDE_EFFECT_CLASSES: ReadonlySet<string> = new Set([
    'Read',
    'Write',
    'Admin',
]);
const CANONICAL_AUDIT_LEVELS: ReadonlySet<string> = new Set([
    'None',
    'Errors',
    'Always',
]);

type AuthorshipHistoryResult =
    | { Status: 'Confirmed'; AuthorUserId: string }
    | { Status: 'Unverifiable'; Reason: string };

/**
 * Server-only subclass for the `MJ: Remote Operations` entity:
 *  - Enforces Owner-only creation, deletion, and code/approval/governance/override writes.
 *  - Preserves sync-exempt operator override columns (`OperatorExposureOverride`,
 *    `OperatorIsInvokableOverride`, `OperatorMaxCallsPerMinuteOverride`) during `mj sync push`.
 *  - Enforces `MJActionEntityServer`-equivalent code-approval rules: any edit to code, libraries,
 *    or security-relevant fields resets `CodeApprovalStatus = 'Pending'` and clears approval stamps;
 *    approval refuses self-approval via `MJ: Record Changes` and stamps `CodeApprovedByUserID` /
 *    `CodeApprovedAt` strictly server-side.
 *  - Handles AI-from-Description code generation for `GenerationType = 'AI'` operations.
 */
@RegisterClass(BaseEntity, 'MJ: Remote Operations')
export class MJRemoteOperationEntityServer extends MJRemoteOperationEntity {
    /** Page size for newest-first `MJ: Record Changes` scans during self-approval verification. */
    private static readonly AUTHORSHIP_HISTORY_PAGE_SIZE = 50; // Tuning: balances round-trips vs payload size during authorship verification
    /** Maximum pages scanned (500 newest rows) before failing closed on unbounded metadata churn. */
    private static readonly MAX_AUTHORSHIP_HISTORY_PAGES = 10; // ResourceGuard: bounds authorship history scan to 500 rows before failing closed

    /**
     * Transient (never persisted) flag — set it before `Save()` to force regeneration even when `Description`
     * is unchanged. Reset to false after every save, matching Action.ForceCodeGeneration.
     */
    public ForceCodeGeneration = false;

    constructor(Entity: EntityInfo, Provider: IEntityDataProvider | null = null) {
        super(Entity, Provider);
        const md = new Metadata(); // global-provider-ok: constructor-time provider-type check
        if (md.ProviderType !== 'Database') {
            throw new Error(
                'MJRemoteOperationEntityServer is server/database-only — remove @memberjunction/core-entities-server from client applications.',
            );
        }
    }

    /**
     * Enforces Owner-only write rules and external exposure invariants on create and update.
     */
    public override Validate(): ValidationResult {
        const result = super.Validate();

        if (!CallerIsOwner(this.ContextCurrentUser)) {
            const touchingProtected = !this.IsSaved || this.hasDirtyOwnerOnlyField();
            if (touchingProtected) {
                result.Errors.push(
                    new ValidationErrorInfo(
                        'ID',
                        OwnerOnlyRefusal(REMOTE_OP_OWNER_ONLY_LABEL, this.IsSaved ? 'update' : 'create'),
                        this.ID,
                        ValidationErrorType.Failure,
                    ),
                );
            }
        }

        // Enforce strict case-sensitive canonical enum spellings across both SQL Server and PostgreSQL.
        if (this.ExposureTier && !CANONICAL_EXPOSURE_TIERS.has(this.ExposureTier)) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'ExposureTier',
                    `ExposureTier must be one of 'Internal', 'AuthenticatedExternal', or 'PublicAnonymous' (case-sensitive).`,
                    this.ExposureTier,
                    ValidationErrorType.Failure,
                ),
            );
        }
        if (this.OperatorExposureOverride && !CANONICAL_EXPOSURE_TIERS.has(this.OperatorExposureOverride)) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'OperatorExposureOverride',
                    `OperatorExposureOverride must be one of 'Internal', 'AuthenticatedExternal', or 'PublicAnonymous' (case-sensitive).`,
                    this.OperatorExposureOverride,
                    ValidationErrorType.Failure,
                ),
            );
        }
        if (this.SideEffectClass && !CANONICAL_SIDE_EFFECT_CLASSES.has(this.SideEffectClass)) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'SideEffectClass',
                    `SideEffectClass must be one of 'Read', 'Write', or 'Admin' (case-sensitive).`,
                    this.SideEffectClass,
                    ValidationErrorType.Failure,
                ),
            );
        }
        if (this.DefaultAuditLevel && !CANONICAL_AUDIT_LEVELS.has(this.DefaultAuditLevel)) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'DefaultAuditLevel',
                    `DefaultAuditLevel must be one of 'None', 'Errors', or 'Always' (case-sensitive).`,
                    this.DefaultAuditLevel,
                    ValidationErrorType.Failure,
                ),
            );
        }

        if (this.ExposureTier === 'PublicAnonymous') {
            if (this.SideEffectClass === 'Admin') {
                result.Errors.push(
                    new ValidationErrorInfo(
                        'SideEffectClass',
                        "PublicAnonymous remote operations cannot declare SideEffectClass='Admin'.",
                        this.SideEffectClass,
                        ValidationErrorType.Failure,
                    ),
                );
            }
            if (this.RequiresSystemUser) {
                result.Errors.push(
                    new ValidationErrorInfo(
                        'RequiresSystemUser',
                        'PublicAnonymous remote operations cannot declare RequiresSystemUser=true.',
                        this.RequiresSystemUser,
                        ValidationErrorType.Failure,
                    ),
                );
            }
        }

        result.Success = result.Success && result.Errors.length === 0;
        return result;
    }

    /**
     * Save override: enforces Owner-only guards (including ReplayOnly), preserves operator overrides
     * during metadata pushes, runs AI regeneration when needed, applies code-approval + anti-self-approval
     * rules, and commits atomically inside a transaction.
     */
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (!CallerIsOwner(this.ContextCurrentUser)) {
            if (options?.ReplayOnly) {
                return RecordOwnerOnlyRefusal(
                    this,
                    this.IsSaved ? 'update' : 'create',
                    OwnerOnlyRefusal(REMOTE_OP_OWNER_ONLY_LABEL, 'replay'),
                );
            }
            if (!this.IsSaved || this.hasDirtyOwnerOnlyField()) {
                return RecordOwnerOnlyRefusal(
                    this,
                    this.IsSaved ? 'update' : 'create',
                    OwnerOnlyRefusal(REMOTE_OP_OWNER_ONLY_LABEL, this.IsSaved ? 'update' : 'create'),
                );
            }
        }

        await AIEngine.Instance.Config(false, this.ContextCurrentUser);
        await DocumentationEngine.Instance.Config(false, this.ContextCurrentUser);

        const provider = this.ProviderToUse as unknown as DatabaseProviderBase;
        await provider.BeginTransaction();
        try {
            const stored = this.IsSaved ? await this.readStoredGovernanceState() : null;

            // Preserve sync-exempt operator override columns across `mj sync push` so release
            // metadata updates can never undo an operator's emergency kill-switch or exposure demotion.
            if (stored && IsMetadataPushInProgress()) {
                this.OperatorExposureOverride = stored.OperatorExposureOverride;
                this.OperatorIsInvokableOverride = stored.OperatorIsInvokableOverride;
                this.OperatorMaxCallsPerMinuteOverride = stored.OperatorMaxCallsPerMinuteOverride;
            }

            let newCodeGenerated = false;
            if (this.ShouldRegenerate()) {
                const result = await this.GenerateCode();
                if (!result.Success) {
                    throw new Error(`Failed to generate code for Remote Operation '${this.Name}': ${result.Comments}`);
                }
                this.Code = result.Code;
                this.CodeComments = result.Comments;
                this.LibrariesObject = result.Libraries;
                newCodeGenerated = true;
            }
            this.ForceCodeGeneration = false;

            await this.applyCodeApprovalRules(newCodeGenerated, stored);

            if (await super.Save(options)) {
                await provider.CommitTransaction();
                return true;
            }
            await provider.RollbackTransaction();
            return false;
        } catch (e) {
            await provider.RollbackTransaction();
            throw e;
        }
    }

    /**
     * Delete override: only an Owner may delete a Remote Operation governance record.
     */
    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        if (!CallerIsOwner(this.ContextCurrentUser)) {
            return RecordOwnerOnlyRefusal(
                this,
                'delete',
                OwnerOnlyRefusal(REMOTE_OP_OWNER_ONLY_LABEL, 'delete'),
            );
        }
        return super.Delete(options);
    }

    /** AI regeneration runs only for `GenerationType='AI'` ops whose `Description` changed (or new/forced) and that aren't locked. */
    protected ShouldRegenerate(): boolean {
        return (
            this.GenerationType === 'AI' &&
            !this.CodeLocked &&
            (Boolean(this.GetFieldByName('Description')?.Dirty) || (!this.IsSaved && !this.Code) || this.ForceCodeGeneration)
        );
    }

    /**
     * Enforces code-approval invariants ported from `MJActionEntityServer`:
     *  1. Determines code-bearing status from both stored and incoming `GenerationType`, `Code`, and `Libraries`.
     *  2. Any new code-bearing record, regenerated body, or dirty code/libraries/security field resets
     *     `CodeApprovalStatus = 'Pending'` and clears `CodeApprovedByUserID` + `CodeApprovedAt`.
     *  3. Transitioning to `'Approved'` without editing code/security fields requires an Owner caller,
     *     refuses self-approval via `MJ: Record Changes`, and stamps `CodeApprovedByUserID`/`CodeApprovedAt`
     *     server-side.
     *  4. Non-approval saves never trust client-supplied approval stamps.
     */
    protected async applyCodeApprovalRules(
        newCodeGenerated: boolean,
        stored: StoredRemoteOperationGovernanceState | null,
    ): Promise<void> {
        const generationTypeField = this.GetFieldByName('GenerationType');
        const codeField = this.GetFieldByName('Code');
        const librariesField = this.GetFieldByName('Libraries');
        const statusField = this.GetFieldByName('CodeApprovalStatus');

        const newIsCodeBearing = IsCodeBearingRemoteOperation({
            GenerationType: this.GenerationType,
            Code: this.Code,
            Libraries: this.Libraries,
        });
        const oldGenerationType =
            stored?.GenerationType ??
            (generationTypeField && 'OldValue' in generationTypeField
                ? (generationTypeField.OldValue as MJRemoteOperationEntity['GenerationType'] | null | undefined)
                : null);
        const oldCode =
            stored?.Code ??
            (codeField && 'OldValue' in codeField ? (codeField.OldValue as string | null | undefined) : null);
        const oldLibraries =
            stored?.Libraries ??
            (librariesField && 'OldValue' in librariesField ? (librariesField.OldValue as string | null | undefined) : null);

        const storedIsCodeBearing =
            this.IsSaved &&
            IsCodeBearingRemoteOperation({
                GenerationType: oldGenerationType,
                Code: oldCode,
                Libraries: oldLibraries,
            });

        if (!newIsCodeBearing && !storedIsCodeBearing) {
            this.CodeApprovedByUserID = null;
            this.CodeApprovedAt = null;
            return;
        }

        const codeOrSecurityEdited =
            newCodeGenerated ||
            !this.IsSaved ||
            CODE_APPROVAL_RELEVANT_FIELDS.some((name) => Boolean(this.GetFieldByName(name)?.Dirty));

        if (!newCodeGenerated && IsMetadataPushInProgress()) {
            const parsedStoredApprovedAt =
                stored?.CodeApprovedAt !== null && stored?.CodeApprovedAt !== undefined
                    ? new Date(stored.CodeApprovedAt)
                    : null;
            const hasValidStoredApproval =
                stored?.CodeApprovalStatus === 'Approved' &&
                typeof stored.CodeApprovedByUserID === 'string' &&
                stored.CodeApprovedByUserID.trim().length > 0 &&
                parsedStoredApprovedAt !== null &&
                !Number.isNaN(parsedStoredApprovedAt.getTime());
            if (!codeOrSecurityEdited && this.CodeApprovalStatus === 'Approved' && hasValidStoredApproval) {
                // Unchanged definition with both valid approver ID and timestamp preserves its approval stamps.
                this.CodeApprovedByUserID = stored.CodeApprovedByUserID;
                this.CodeApprovedAt = parsedStoredApprovedAt;
            } else {
                // Any changed definition or unattributed/previously-Pending record requires renewed Owner review.
                if (this.CodeApprovalStatus === 'Approved') {
                    this.CodeApprovalStatus = 'Pending';
                }
                this.CodeApprovedByUserID = null;
                this.CodeApprovedAt = null;
            }
            return;
        }

        if (codeOrSecurityEdited) {
            this.CodeApprovalStatus = 'Pending';
            this.CodeApprovedByUserID = null;
            this.CodeApprovedAt = null;
            return;
        }

        const storedStatus =
            stored?.CodeApprovalStatus ??
            (statusField && 'OldValue' in statusField
                ? (statusField.OldValue as RemoteOpCodeApprovalStatus | null | undefined)
                : null) ??
            null;

        if (this.CodeApprovalStatus === 'Approved' && storedStatus !== 'Approved') {
            if (!this.ContextCurrentUser?.ID) {
                throw new Error(
                    'Approving remote operation code requires a ContextCurrentUser to record CodeApprovedByUserID.',
                );
            }
            const authorship = await this.readLastCodeAuthor();
            if (authorship.Status === 'Unverifiable') {
                throw new Error(
                    `Cannot verify code authorship history for remote operation ${this.ID} (${authorship.Reason}); refusing approval.`,
                );
            }
            if (UUIDsEqual(authorship.AuthorUserId, this.ContextCurrentUser.ID)) {
                throw new Error(
                    "Self-approval is not permitted: the user who last modified this remote operation's code or security configuration cannot approve it.",
                );
            }
            this.CodeApprovedByUserID = this.ContextCurrentUser.ID;
            this.CodeApprovedAt = new Date();
            return;
        }

        if (this.CodeApprovalStatus !== 'Approved') {
            this.CodeApprovedByUserID = null;
            this.CodeApprovedAt = null;
            return;
        }

        this.CodeApprovedByUserID = stored?.CodeApprovedByUserID ?? null;
        this.CodeApprovedAt = stored?.CodeApprovedAt ? new Date(stored.CodeApprovedAt) : null;
    }

    /**
     * Reads the UserID of the most recent `MJ: Record Changes` entry that created this record or
     * modified any code/security-relevant field. Fails closed if authorship history cannot be verified.
     */
    private async readLastCodeAuthor(): Promise<AuthorshipHistoryResult> {
        if (!this.ID) {
            return { Status: 'Unverifiable', Reason: 'unsaved remote operation without an ID' };
        }
        const safeRawId = EscapeSQLString(this.ID);
        const concatId =
            this.PrimaryKey && typeof this.PrimaryKey.ToConcatenatedString === 'function'
                ? this.PrimaryKey.ToConcatenatedString()
                : `ID|${this.ID}`;
        const safeConcatId = EscapeSQLString(concatId);
        const recordFilter =
            safeConcatId === safeRawId
                ? `RecordID='${safeRawId}'`
                : `RecordID IN ('${safeConcatId}','${safeRawId}')`;
        const entityFilter = this.EntityInfo?.ID
            ? `EntityID='${EscapeSQLString(this.EntityInfo.ID)}' AND ${recordFilter}`
            : recordFilter;

        const pageSize = MJRemoteOperationEntityServer.AUTHORSHIP_HISTORY_PAGE_SIZE;
        const maxPages = MJRemoteOperationEntityServer.MAX_AUTHORSHIP_HISTORY_PAGES;
        let totalInspected = 0;

        for (let page = 0; page < maxPages; page++) {
            const result = await this.RunViewProviderToUse.RunView<{
                UserID: string | null;
                Type?: string | null;
                ChangesJSON?: string | null;
            }>(
                {
                    EntityName: 'MJ: Record Changes',
                    ExtraFilter: entityFilter,
                    OrderBy: 'ChangedAt DESC, ID DESC',
                    StartRow: page * pageSize,
                    MaxRows: pageSize,
                    SkipTotalRowCount: true,
                    Fields: ['UserID', 'Type', 'ChangesJSON'],
                    ResultType: 'simple',
                    BypassCache: true,
                },
                this.ContextCurrentUser,
            );
            if (!result.Success) {
                return {
                    Status: 'Unverifiable',
                    Reason: `MJ: Record Changes query failed: ${result.ErrorMessage ?? 'Unknown error'}`,
                };
            }
            const rows = result.Results ?? [];
            if (rows.length === 0) {
                if (page === 0) {
                    return { Status: 'Unverifiable', Reason: 'no MJ: Record Changes rows found' };
                }
                break;
            }
            totalInspected += rows.length;

            for (const row of rows) {
                if (row.Type === 'Create') {
                    const authorId = typeof row.UserID === 'string' ? row.UserID.trim() : '';
                    if (!authorId) {
                        return { Status: 'Unverifiable', Reason: 'Create record change has no UserID' };
                    }
                    return { Status: 'Confirmed', AuthorUserId: authorId };
                }

                // Distinguish opaque/unparseable Update history from confirmed code authorship:
                // still fail closed, but report unverifiable history accurately rather than misattributing authorship.
                if (!row.ChangesJSON) {
                    return {
                        Status: 'Unverifiable',
                        Reason: 'Update record change is missing field-level ChangesJSON diff details',
                    };
                }
                let parsed: Record<string, unknown> | null = null;
                try {
                    const rawParsed = JSON.parse(row.ChangesJSON) as unknown;
                    if (!rawParsed || typeof rawParsed !== 'object' || Array.isArray(rawParsed)) {
                        return {
                            Status: 'Unverifiable',
                            Reason: 'Update record change has non-object ChangesJSON diff details',
                        };
                    }
                    parsed = rawParsed as Record<string, unknown>;
                } catch {
                    return {
                        Status: 'Unverifiable',
                        Reason: 'Update record change has malformed ChangesJSON diff details',
                    };
                }

                const isCodeRelevant = Object.keys(parsed).some((key) =>
                    CODE_APPROVAL_RELEVANT_FIELD_SET.has(key.trim().toLowerCase()),
                );
                if (isCodeRelevant) {
                    const authorId = typeof row.UserID === 'string' ? row.UserID.trim() : '';
                    if (!authorId) {
                        return { Status: 'Unverifiable', Reason: 'code-bearing record change has no UserID' };
                    }
                    return { Status: 'Confirmed', AuthorUserId: authorId };
                }
            }

            if (rows.length < pageSize) {
                break;
            }
        }

        return {
            Status: 'Unverifiable',
            Reason: `no code-bearing change found across ${totalInspected} MJ: Record Changes row(s)`,
        };
    }

    /** Reads the authoritative pre-save code approval and operator override columns bypassing cache. */
    private async readStoredGovernanceState(): Promise<StoredRemoteOperationGovernanceState | null> {
        if (!this.RunViewProviderToUse || typeof this.RunViewProviderToUse.RunView !== 'function') {
            throw new Error(
                `Failed to verify stored governance state for remote operation ${this.ID}: RunViewProviderToUse is unavailable.`,
            );
        }
        const whereClause =
            this.PrimaryKey && typeof this.PrimaryKey.ToWhereClause === 'function'
                ? this.PrimaryKey.ToWhereClause()
                : `ID='${EscapeSQLString(this.ID)}'`;
        const entityName = this.EntityInfo?.Name || 'MJ: Remote Operations';
        const result = await this.RunViewProviderToUse.RunView<StoredRemoteOperationGovernanceState>(
            {
                EntityName: entityName,
                ExtraFilter: whereClause,
                Fields: [
                    'GenerationType',
                    'Code',
                    'Libraries',
                    'CodeApprovalStatus',
                    'CodeApprovedByUserID',
                    'CodeApprovedAt',
                    'OperatorExposureOverride',
                    'OperatorIsInvokableOverride',
                    'OperatorMaxCallsPerMinuteOverride',
                ],
                ResultType: 'simple',
                BypassCache: true,
            },
            this.ContextCurrentUser,
        );
        if (!result.Success) {
            throw new Error(
                `Failed to verify stored governance state for remote operation ${this.ID}: ${result.ErrorMessage ?? 'Unknown error'}`,
            );
        }
        if (result.Results && result.Results.length > 0) {
            return result.Results[0];
        }
        return null;
    }

    private hasDirtyOwnerOnlyField(): boolean {
        return OWNER_ONLY_FIELDS.some((name) => Boolean(this.GetFieldByName(name)?.Dirty));
    }

    /**
     * Asks the `Generate Remote Operation Code` prompt to author the body of `InternalExecute` from this op's
     * Description + typed I/O contract + the available libraries.
     */
    public async GenerateCode(): Promise<RemoteOperationGeneratedCode> {
        try {
            await AIEngine.Instance.Config(false, this.ContextCurrentUser);
            const aiPrompt = AIEngine.Instance.Prompts.find((p) => p.Name === 'Generate Remote Operation Code');
            if (!aiPrompt) {
                throw new Error('Failed to find AI prompt template: "Generate Remote Operation Code"');
            }

            const runner = new AIPromptRunner();
            const params = new AIPromptParams();
            params.prompt = aiPrompt;
            params.data = this.PreparePromptData();
            params.contextUser = this.ContextCurrentUser;

            const result = await runner.ExecutePrompt<{
                code: string;
                explanation: string;
                libraries: Array<{ Library: string; ItemsUsed: string[] }>;
            }>(params);

            if (result.success && result.result) {
                return {
                    Success: true,
                    Code: (result.result.code ?? '').trim(),
                    Comments: result.result.explanation ?? '',
                    Libraries: (result.result.libraries ?? [])
                        .filter((l) => !!l?.Library)
                        .map((l) => ({ Library: l.Library, ItemsUsed: l.ItemsUsed ?? [] })),
                };
            }
            return { Success: false, Code: '', Comments: result.errorMessage ?? 'Failed to generate code', Libraries: [] };
        } catch (e) {
            LogError(e);
            throw e;
        }
    }

    /** Builds the template variables consumed by remote-operation-generation.template.md. */
    protected PreparePromptData(): Record<string, unknown> {
        return {
            name: this.Name,
            operationKey: this.OperationKey,
            executionMode: this.ExecutionMode,
            description: this.Description ?? '',
            inputTypeName: this.InputTypeName ?? 'unknown',
            inputTypeDefinition: this.InputTypeDefinition ?? '',
            outputTypeName: this.OutputTypeName ?? 'unknown',
            outputTypeDefinition: this.OutputTypeDefinition ?? '',
            availableLibraries: this.GenerateLibrariesContext(),
        };
    }

    /** The libraries an authored body may import from, with their documentation. */
    protected GenerateLibrariesContext(): Array<{ Name: string; Description: string; Items: Array<{ Name: string; Content: string }> }> {
        return DocumentationEngine.Instance.Libraries.map((library: MJLibraryEntityExtended) => ({
            Name: library.Name,
            Description: library.Description,
            Items: library.Items.map((item: MJLibraryItemEntityExtended) => ({ Name: item.Name, Content: item.HTMLContent })),
        }));
    }
}

/** True when a Remote Operation record carries generated or inline executable code/libraries. */
export function IsCodeBearingRemoteOperation(row: {
    GenerationType?: string | null;
    Code?: string | null;
    Libraries?: string | null;
}): boolean {
    if (row.GenerationType === 'AI' || row.GenerationType === 'Default') {
        return true;
    }
    if (typeof row.Code === 'string' && row.Code.trim().length > 0) {
        return true;
    }
    if (typeof row.Libraries === 'string' && row.Libraries.trim().length > 0 && row.Libraries.trim() !== '[]') {
        return true;
    }
    return false;
}
