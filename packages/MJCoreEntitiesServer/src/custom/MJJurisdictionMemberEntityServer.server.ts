import {
    BaseEntity,
    BaseEntityResult,
    EntitySaveOptions,
    IEntityDataProvider,
    IMetadataProvider,
    RunView,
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

/**
 * Server-side subclass for `MJ: Jurisdiction Members`.
 *
 * Enforces DAG integrity on the jurisdiction containment hierarchy:
 * 1. Prevents a jurisdiction from referencing itself as a member.
 * 2. Prevents duplicate `(GroupJurisdictionID, MemberJurisdictionID)` edges.
 * 3. Prevents multi-hop cycles (e.g., `A -> B -> C -> A`) so transitive jurisdiction expansion
 *    in `JurisdictionResolver` always terminates cleanly on a valid DAG.
 */
@RegisterClass(BaseEntity, 'MJ: Jurisdiction Members')
export class MJJurisdictionMemberEntityServer extends MJJurisdictionMemberEntity {
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (options?.ReplayOnly) {
            return super.Save(options);
        }

        const groupId = this.GroupJurisdictionID?.trim() ?? '';
        const memberId = this.MemberJurisdictionID?.trim() ?? '';
        if (!groupId || !memberId) {
            return this.failSave('Both GroupJurisdictionID and MemberJurisdictionID are required.');
        }

        if (UUIDsEqual(groupId, memberId)) {
            return this.failSave('A jurisdiction cannot be a member of itself.');
        }

        const provider = asMetadataProvider(this.ProviderToUse);
        if (!provider) {
            return this.failSave('Unable to validate jurisdiction hierarchy: no metadata provider available.');
        }
        const contextUser = this.ContextCurrentUser ?? provider.CurrentUser;
        const rv = RunView.FromMetadataProvider(provider);
        const existingRes = await rv.RunView<JurisdictionMemberEdge>(
            {
                EntityName: 'MJ: Jurisdiction Members',
                Fields: ['ID', 'GroupJurisdictionID', 'MemberJurisdictionID'],
                ResultType: 'simple',
                BypassCache: true,
            },
            contextUser,
        );
        if (!existingRes.Success) {
            return this.failSave(
                existingRes.ErrorMessage || 'Failed to validate jurisdiction hierarchy before saving.',
            );
        }

        const ignoreId = this.IsSaved ? this.ID : null;
        const edges = existingRes.Results ?? [];
        const duplicate = edges.find(
            (e) =>
                (!ignoreId || !e.ID || !UUIDsEqual(e.ID, ignoreId)) &&
                UUIDsEqual(e.GroupJurisdictionID, groupId) &&
                UUIDsEqual(e.MemberJurisdictionID, memberId),
        );
        if (duplicate) {
            return this.failSave('This jurisdiction membership relationship already exists.');
        }

        if (WouldJurisdictionMembershipCreateCycle(groupId, memberId, edges, ignoreId)) {
            return this.failSave(
                'Cannot save jurisdiction membership: this relationship would create a cycle in the jurisdiction hierarchy.',
            );
        }

        return super.Save(options);
    }

    private failSave(message: string): false {
        const result = new BaseEntityResult();
        result.Success = false;
        result.Message = message;
        result.StartedAt = new Date();
        result.EndedAt = new Date();
        this.ResultHistory.push(result);
        return false;
    }
}

export function LoadMJJurisdictionMemberEntityServer(): void {
    // Ensures bundler retains @RegisterClass side effect for MJJurisdictionMemberEntityServer.
}
