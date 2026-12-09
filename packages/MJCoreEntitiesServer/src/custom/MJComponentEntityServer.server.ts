import {
    BaseEntity,
    EntityDeleteOptions,
    EntitySaveOptions,
    SimpleEmbeddingResult,
    type IMetadataProvider,
} from "@memberjunction/core";
import { RegisterClass } from "@memberjunction/global";
import { ComputeComponentFingerprintAsync, MJComponentEntityExtended } from "@memberjunction/core-entities";
import { EmbedTextLocalHelper, IsLocalEmbeddingStaleHelper } from "./util";
import { FormScopeRefusalResult } from "./FormScopeGuard";
import { ComponentGuardRefusal, type GuardedComponentRow } from "./FormComponentGuard";
import { ApplyApprovalRulesAsync, ApprovalRefusalResult, RecordMissingApprovedFingerprintAsync, type StoredApprovalRow } from "./approvalStamp";

/**
 * Server-side `MJ: Components` entity.
 *
 * Generates the `FunctionalRequirements` and `TechnicalDesign` embeddings on save.
 *
 * Also guards the component behind a full custom form or panel (`ComponentGuardRefusal`). A form
 * or panel draws the component its row points at, and a form's spec can load a component by name,
 * so a change to a component can change what other people's forms draw:
 * - without the `Manage Form Defaults` grant, any update, whatever columns it changes, and a
 *   delete are allowed only for a component of the caller's own (`IsCallersOwnComponent`): used
 *   by at least one row and only by the caller's own personal rows, or used by no row and created
 *   by the caller;
 * - with the grant, a delete, or an update that changes the specification, status, name,
 *   namespace or type, is allowed unless another user's personal row uses the component.
 * Without the grant, a created or renamed component also may not share its name with another
 * component that is not the caller's own. A save or delete with no caller (a trusted server
 * context) is not checked.
 *
 * The rows, the stored columns and the creator are read in one batch as the caller. The creator is
 * the component's `Create` record in `MJ: Record Changes` with `Source` 'Internal', which the
 * platform writes with every insert and which a caller cannot create through the API. The changed columns are
 * found by comparing with the stored row, not with the values as loaded. When a read fails, the
 * write is refused. The check needs a query and `Validate()` is synchronous, so it runs in `Save()`
 * (an ordinary save and a `ReplayOnly` save alike) and in `Delete()`, before the write.
 *
 * Approval (`ApprovalStatus`) is a server act: a save that moves it to Approved records the context
 * user, the time and the fingerprint of this version's specification (`ApplyApprovalRulesAsync`).
 */
@RegisterClass(BaseEntity, 'MJ: Components')
export class MJComponentEntityServer extends MJComponentEntityExtended  {
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const operation = this.IsSaved ? 'update' : 'create';
        const refusal = await ComponentGuardRefusal(this.guardedRow, operation);
        if (refusal) {
            this.RegisterResultHistoryEntry(FormScopeRefusalResult(operation, refusal));
            return false;
        }
        if (!await this.applyApprovalAsync(options)) {
            return false;
        }
        await this.GenerateEmbeddingsByFieldName([
            { 
                fieldName: "FunctionalRequirements", 
                vectorFieldName: "FunctionalRequirementsVector", 
                modelFieldName: "FunctionalRequirementsVectorEmbeddingModelID",
                binaryVectorFieldName: "FunctionalRequirementsVectorBinary"
            },
            { 
                fieldName: "TechnicalDesign", 
                vectorFieldName: "TechnicalDesignVector", 
                modelFieldName: "TechnicalDesignVectorEmbeddingModelID",
                binaryVectorFieldName: "TechnicalDesignVectorBinary"
            }
        ]);
        const saveResult: boolean = await super.Save(options);
        return saveResult;
    }

    /**
     * Applies the approval rules. Nothing in this save derives the specification or version, so an
     * approving save stamps the fingerprint now and writes it with the row.
     * @returns false when the save was refused (the reason is in `LatestResult`)
     */
    private async applyApprovalAsync(options?: EntitySaveOptions): Promise<boolean> {
        type StoredComponentApproval = StoredApprovalRow & {
            Specification?: string | null;
            Version?: string | null;
        };
        try {
            const approving =
                !options?.ReplayOnly &&
                await ApplyApprovalRulesAsync<StoredComponentApproval>(
                    this,
                    'ApprovalStatus',
                    this.ApprovalStatus,
                    undefined,
                    {
                        StoredFields: ['Specification', 'Version'],
                        HasDefinitionChange: (stored) =>
                            (this.Specification ?? '') !== (stored.Specification ?? '') ||
                            (this.Version ?? '') !== (stored.Version ?? ''),
                        ComputeStoredFingerprint: (stored) =>
                            ComputeComponentFingerprintAsync({
                                Specification: stored.Specification ?? '',
                                Version: stored.Version ?? '',
                            }),
                    },
                );
            if (approving) {
                this.ApprovedFingerprint = await ComputeComponentFingerprintAsync(this);
            }
            return true;
        } catch (e) {
            this.RegisterResultHistoryEntry(ApprovalRefusalResult(this, e));
            return false;
        }
    }

    /**
     * D55: records the fingerprint of this component version when it is Approved with none on record
     * (see `RecordMissingApprovedFingerprintAsync`). Writes the row directly, without the guard,
     * embeddings and approval rules in {@link Save}.
     */
    public async RecordMissingApprovedFingerprintAsync(): Promise<boolean> {
        return RecordMissingApprovedFingerprintAsync(this, 'ApprovalStatus', () => ComputeComponentFingerprintAsync(this), (writeOptions) => super.Save(writeOptions));
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const refusal = await ComponentGuardRefusal(this.guardedRow, 'delete');
        if (refusal) {
            this.RegisterResultHistoryEntry(FormScopeRefusalResult('delete', refusal));
            return false;
        }
        return super.Delete(options);
    }
 
    /**
     * Simple proxy to local helper method for embeddings. Needed for BaseEntity sub-classes that want to use embeddings built into BaseEntity
     * @param textToEmbed 
     * @returns 
     */
    protected override async EmbedTextLocal(textToEmbed: string): Promise<SimpleEmbeddingResult> {
        return EmbedTextLocalHelper(this, textToEmbed);
    }

    /** A stored vector from a model other than the default local one is re-embedded on save. */
    protected override async IsEmbeddingStale(embeddingModelID: string | null): Promise<boolean> {
        return IsLocalEmbeddingStaleHelper(this, embeddingModelID);
    }

    /** This component as the guard reads it. Built here because `ActiveUser` is protected on `BaseEntity`. */
    private get guardedRow(): GuardedComponentRow {
        return {
            ActiveUser: this.ActiveUser,
            ID: this.ID,
            Values: {
                Specification: this.Specification,
                Status: this.Status,
                Name: this.Name,
                Type: this.Type,
                Namespace: this.Namespace,
            },
            RunViewProvider: this.RunViewProviderToUse,
            MetadataProvider: this.ProviderToUse as unknown as IMetadataProvider,
        };
    }
}
