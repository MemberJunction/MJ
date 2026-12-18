import {
    BaseEntity,
    IEntityDataProvider,
    IMetadataProvider,
    RunView,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
} from '@memberjunction/core';
import { MJJurisdictionMemberEntity } from '@memberjunction/core-entities';
import { GroupByUUID, RegisterClass, UUIDSet, UUIDsEqual } from '@memberjunction/global';

/** Edge shape for jurisdiction membership graph validation. */
export interface JurisdictionMemberEdge {
    ID?: string;
    GroupJurisdictionID: string;
    MemberJurisdictionID: string;
}

/**
 * Returns true if adding `groupId -> memberId` (`groupId` contains `memberId`) would create
 * a self-loop or directed cycle given `existingEdges`.
 */
export function WouldJurisdictionMembershipCreateCycle(
    groupId: string,
    memberId: string,
    existingEdges: ReadonlyArray<JurisdictionMemberEdge>,
    ignoreEdgeId?: string | null,
): boolean {
    if (UUIDsEqual(groupId, memberId)) {
        return true;
    }

    const filtered = ignoreEdgeId
        ? existingEdges.filter((e) => !e.ID || !UUIDsEqual(e.ID, ignoreEdgeId))
        : existingEdges;
    const parentsByMember = GroupByUUID(filtered, (e) => e.MemberJurisdictionID);

    // Adding groupId -> memberId creates a cycle iff memberId is already an ancestor of groupId
    // (i.e. walking upward from groupId through existing parent edges reaches memberId).
    const visited = new UUIDSet();
    const queue: string[] = [groupId];
    visited.Add(groupId);

    while (queue.length > 0) {
        const current = queue.shift()!;
        const parents = parentsByMember.Get(current) ?? [];
        for (const edge of parents) {
            if (UUIDsEqual(edge.GroupJurisdictionID, memberId)) {
                return true;
            }
            if (!visited.Has(edge.GroupJurisdictionID)) {
                visited.Add(edge.GroupJurisdictionID);
                queue.push(edge.GroupJurisdictionID);
            }
        }
    }
    return false;
}

function asMetadataProvider(
    provider: IEntityDataProvider | IMetadataProvider | null | undefined,
): IMetadataProvider | null {
    if (!provider || !('ProviderType' in provider)) {
        return null;
    }
    return provider;
}

/** The two columns that define a membership edge; the invariants can only change when one of them does. */
const EDGE_FIELD_NAMES = ['GroupJurisdictionID', 'MemberJurisdictionID'] as const;

/**
 * Server-side subclass for `MJ: Jurisdiction Members`.
 *
 * Enforces DAG integrity on the jurisdiction containment hierarchy in `ValidateAsync`, so a
 * refusal reaches the caller through the standard `LatestResult` validation path:
 * 1. Prevents a jurisdiction from referencing itself as a member.
 * 2. Prevents duplicate `(GroupJurisdictionID, MemberJurisdictionID)` edges.
 * 3. Prevents multi-hop cycles (e.g., `A -> B -> C -> A`) so transitive jurisdiction expansion
 *    in `JurisdictionResolver` always terminates cleanly on a valid DAG.
 *
 * The existing edges are only read when the row is new or one of its two jurisdiction columns
 * is dirty. A `ReplayOnly` save skips validation in `BaseEntity.Save()`, so it never reaches here.
 */
@RegisterClass(BaseEntity, 'MJ: Jurisdiction Members')
export class MJJurisdictionMemberEntityServer extends MJJurisdictionMemberEntity {
    /** Opts in to `ValidateAsync` on every save; the base default skips it. */
    public override get DefaultSkipAsyncValidation(): boolean {
        return false;
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        const result = await super.ValidateAsync();
        if (!result.Success || !this.edgeNeedsValidation()) {
            return result;
        }

        const groupId = this.GroupJurisdictionID?.trim() ?? '';
        const memberId = this.MemberJurisdictionID?.trim() ?? '';
        if (!groupId || !memberId) {
            return this.addFailure(result, 'Both GroupJurisdictionID and MemberJurisdictionID are required.');
        }
        if (UUIDsEqual(groupId, memberId)) {
            return this.addFailure(result, 'A jurisdiction cannot be a member of itself.');
        }

        const edges = await this.loadExistingEdges();
        if ('Error' in edges) {
            return this.addFailure(result, edges.Error);
        }
        const violation = this.findEdgeViolation(groupId, memberId, edges.Edges);
        return violation ? this.addFailure(result, violation) : result;
    }

    /** True for a new row, or a saved row whose group or member jurisdiction is being changed. */
    private edgeNeedsValidation(): boolean {
        if (!this.IsSaved) {
            return true;
        }
        // A field that cannot be looked up counts as changed: the check fails closed.
        return EDGE_FIELD_NAMES.some((name) => this.GetFieldByName(name)?.Dirty ?? true);
    }

    /**
     * Reads every membership edge straight from the database. `BypassCache` is deliberate: the
     * check must see edges written by other servers a moment ago, or two concurrent saves could
     * each pass against a stale cache and together close a cycle. Fails closed on any read error.
     */
    private async loadExistingEdges(): Promise<{ Edges: JurisdictionMemberEdge[] } | { Error: string }> {
        const provider = asMetadataProvider(this.ProviderToUse);
        if (!provider) {
            return { Error: 'Unable to validate jurisdiction hierarchy: no metadata provider available.' };
        }
        const contextUser = this.ContextCurrentUser ?? provider.CurrentUser;
        const existingRes = await RunView.FromMetadataProvider(provider).RunView<JurisdictionMemberEdge>(
            {
                EntityName: 'MJ: Jurisdiction Members',
                Fields: ['ID', 'GroupJurisdictionID', 'MemberJurisdictionID'],
                ResultType: 'simple',
                BypassCache: true,
                // Every edge is needed: a capped read could miss the edge that closes a cycle.
                IgnoreMaxRows: true,
            },
            contextUser,
        );
        if (!existingRes.Success) {
            return { Error: existingRes.ErrorMessage || 'Failed to validate jurisdiction hierarchy before saving.' };
        }
        return { Edges: existingRes.Results ?? [] };
    }

    /** Returns the message for a duplicate edge or a cycle, or `undefined` when the edge is valid. */
    private findEdgeViolation(
        groupId: string,
        memberId: string,
        edges: ReadonlyArray<JurisdictionMemberEdge>,
    ): string | undefined {
        const ignoreId = this.IsSaved ? this.ID : null;
        const duplicate = edges.some(
            (e) =>
                (!ignoreId || !e.ID || !UUIDsEqual(e.ID, ignoreId)) &&
                UUIDsEqual(e.GroupJurisdictionID, groupId) &&
                UUIDsEqual(e.MemberJurisdictionID, memberId),
        );
        if (duplicate) {
            return 'This jurisdiction membership relationship already exists.';
        }
        if (WouldJurisdictionMembershipCreateCycle(groupId, memberId, edges, ignoreId)) {
            return 'Cannot save jurisdiction membership: this relationship would create a cycle in the jurisdiction hierarchy.';
        }
        return undefined;
    }

    private addFailure(result: ValidationResult, message: string): ValidationResult {
        result.Errors.push(
            new ValidationErrorInfo('MemberJurisdictionID', message, this.MemberJurisdictionID, ValidationErrorType.Failure),
        );
        result.Success = false;
        return result;
    }
}

export function LoadMJJurisdictionMemberEntityServer(): void {
    // Ensures bundler retains @RegisterClass side effect for MJJurisdictionMemberEntityServer.
}
