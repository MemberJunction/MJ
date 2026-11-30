/**
 * @fileoverview Database side of the prompt rule for grounding targets (finding 105): the MJ entities,
 * views, queries and actions a section's extraction prompt may name. The rule is the one that holds for
 * existing concepts (finding 82): a prompt holds only what every reader of the section's source may
 * already see. `GraphStage` then keeps only the targets relevant to each section
 * ({@link SelectRelevantGroundingTargets}).
 *
 * @module @memberjunction/content-pipeline
 */

import { IMetadataProvider, LogError, RunView, UserInfo } from '@memberjunction/core';
import type {
    MJActionAuthorizationEntity,
    MJActionEntity,
    MJEntityAlternateBaseViewEntity,
    MJQueryEntity,
    MJQueryPermissionEntity,
} from '@memberjunction/core-entities';
import { UUIDMap, UUIDSet } from '@memberjunction/global';
import type { ResolvedGraphOverlayConfig, SchemaGroundingTarget } from '@memberjunction/content-pipeline-base';
import { WhereEqual } from '../Filters.js';
import { ContentReaderRoleIDs } from './EntityConceptReadabilityReader.js';

type AlternateViewRow = Pick<MJEntityAlternateBaseViewEntity, 'ID' | 'Name' | 'Description' | 'ViewName'>;
type QueryRow = Pick<MJQueryEntity, 'ID' | 'Name' | 'Description'>;
type QueryPermissionRow = Pick<MJQueryPermissionEntity, 'QueryID' | 'RoleID'>;
type ActionRow = Pick<MJActionEntity, 'ID' | 'Name' | 'Description'>;
type ActionAuthorizationRow = Pick<MJActionAuthorizationEntity, 'ActionID'>;

/** A grounding-target catalog could not be read; the item is retried rather than extracted without it. */
export class GroundingTargetReadError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'GroundingTargetReadError';
    }
}

/** True when each role has an Allow `CanRead` row on the entity and no Deny row. */
function everyRoleCanRead(provider: IMetadataProvider, entityName: string, roleIDs: readonly string[]): boolean {
    const permissions = (provider.EntityByName(entityName)?.Permissions ?? []).filter((p) => p.RoleID);
    const allowed = new UUIDSet(permissions.filter((p) => p.CanRead && !p.IsDeny).map((p) => p.RoleID));
    const denied = new UUIDSet(permissions.filter((p) => p.IsDeny).map((p) => p.RoleID));
    return roleIDs.every((roleID) => allowed.Has(roleID) && !denied.Has(roleID));
}

/**
 * The grounding targets every reader of content may see, for `groundingMode`:
 *   - **Entities: open to every user.** MJ sends the entity catalog (names, descriptions, base table and
 *     view names) to every signed-in user's metadata cache when they sign in, whatever their record
 *     permissions, so naming an entity tells a reader nothing they cannot already see.
 *   - **Alternate base views**, only when every role that reads content can read `MJ: Entity Alternate
 *     Base Views`.
 *   - **Approved queries**, only when every role that reads content can read `MJ: Queries` and run the
 *     query: a query with no `MJ: Query Permissions` rows is open to all (`QueryInfo.UserHasRunPermissions`),
 *     otherwise its permission rows must name every such role.
 *   - **Active actions** (`full-canon` only), only when every such role can read `MJ: Actions` and the
 *     action has no `MJ: Action Authorizations` row (an authorization limits who may run it).
 * No role reading content leaves only the entities. A failed read is logged and throws
 * {@link GroundingTargetReadError}.
 */
export async function LoadGroundingTargetsReadableByEveryContentReader(
    groundingMode: ResolvedGraphOverlayConfig['GroundingMode'],
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<SchemaGroundingTarget[]> {
    if (groundingMode === 'none') {
        return [];
    }
    const targets: SchemaGroundingTarget[] = provider.Entities.map((ent) => ({
        EntityName: 'MJ: Entities',
        RecordID: ent.ID,
        Name: ent.Name,
        Description: ent.Description,
        SynonymsOrKeywords: [ent.BaseTable, ent.BaseView].filter((s): s is string => Boolean(s)),
    }));
    const readerRoleIDs = ContentReaderRoleIDs(provider);
    if (readerRoleIDs.length === 0) {
        return targets;
    }
    const includeViews = everyRoleCanRead(provider, 'MJ: Entity Alternate Base Views', readerRoleIDs);
    const includeQueries = everyRoleCanRead(provider, 'MJ: Queries', readerRoleIDs);
    const includeActions = groundingMode === 'full-canon' && everyRoleCanRead(provider, 'MJ: Actions', readerRoleIDs);

    const rv = RunView.FromMetadataProvider(provider);
    const read = async <T>(entityName: string, fields: string[], filter?: string): Promise<T[]> => {
        const result = await rv.RunView<T>({ EntityName: entityName, Fields: fields, ExtraFilter: filter, ResultType: 'simple', IgnoreMaxRows: true }, contextUser);
        if (!result.Success) {
            const message = `Graph grounding targets: reading ${entityName} failed: ${result.ErrorMessage}`;
            LogError(message);
            throw new GroundingTargetReadError(message);
        }
        return result.Results ?? [];
    };

    if (includeViews) {
        for (const abv of await read<AlternateViewRow>('MJ: Entity Alternate Base Views', ['ID', 'Name', 'Description', 'ViewName'], WhereEqual({ Status: 'Approved' }))) {
            targets.push({ EntityName: 'MJ: Entity Alternate Base Views', RecordID: abv.ID, Name: abv.Name, Description: abv.Description, SynonymsOrKeywords: [abv.ViewName] });
        }
    }
    if (includeQueries) {
        const [queries, permissions] = await Promise.all([
            read<QueryRow>('MJ: Queries', ['ID', 'Name', 'Description'], WhereEqual({ Status: 'Approved' })),
            read<QueryPermissionRow>('MJ: Query Permissions', ['QueryID', 'RoleID']),
        ]);
        const rolesByQuery = new UUIDMap<UUIDSet>();
        for (const p of permissions) {
            rolesByQuery.Set(p.QueryID, (rolesByQuery.Get(p.QueryID) ?? new UUIDSet()).Add(p.RoleID));
        }
        for (const q of queries) {
            const roles = rolesByQuery.Get(q.ID);
            if (!roles || readerRoleIDs.every((roleID) => roles.Has(roleID))) {
                targets.push({ EntityName: 'MJ: Queries', RecordID: q.ID, Name: q.Name, Description: q.Description });
            }
        }
    }
    if (includeActions) {
        const [actions, authorizations] = await Promise.all([
            read<ActionRow>('MJ: Actions', ['ID', 'Name', 'Description'], WhereEqual({ Status: 'Active' })),
            read<ActionAuthorizationRow>('MJ: Action Authorizations', ['ActionID']),
        ]);
        const restricted = new UUIDSet(authorizations.map((a) => a.ActionID));
        for (const act of actions.filter((a) => !restricted.Has(a.ID))) {
            targets.push({ EntityName: 'MJ: Actions', RecordID: act.ID, Name: act.Name, Description: act.Description });
        }
    }
    return targets;
}
