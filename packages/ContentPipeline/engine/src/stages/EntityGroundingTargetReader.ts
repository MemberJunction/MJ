/**
 * @fileoverview Database side of the prompt rule for grounding targets (finding 105, Slice 6.1):
 * filters ONLY the vector-returned candidate target IDs (`<= topK * overfetchFactor`) to those
 * every reader of content may already see. Never loads the full catalog of queries, actions,
 * alternate base views, skills, or agents.
 *
 * @module @memberjunction/content-pipeline
 */

import { IMetadataProvider, LogError, RunView, UserInfo } from '@memberjunction/core';
import type {
    MJActionAuthorizationEntity,
    MJActionEntity,
    MJAIAgentEntity,
    MJAISkillEntity,
    MJEntityAlternateBaseViewEntity,
    MJQueryEntity,
    MJQueryPermissionEntity,
} from '@memberjunction/core-entities';
import { NormalizeUUID, UUIDMap, UUIDSet } from '@memberjunction/global';
import type { ResolvedGraphOverlayConfig, SchemaGroundingTarget } from '@memberjunction/content-pipeline-base';
import { WhereAnyOf, WhereEqual } from '../Filters.js';
import { ContentReaderRoleIDs } from './EntityConceptReadabilityReader.js';

type AlternateViewRow = Pick<MJEntityAlternateBaseViewEntity, 'ID' | 'Name' | 'Description' | 'ViewName'>;
type QueryRow = Pick<MJQueryEntity, 'ID' | 'Name' | 'Description'>;
type QueryPermissionRow = Pick<MJQueryPermissionEntity, 'QueryID' | 'RoleID'>;
type ActionRow = Pick<MJActionEntity, 'ID' | 'Name' | 'Description'>;
type ActionAuthorizationRow = Pick<MJActionAuthorizationEntity, 'ActionID'>;
type SkillRow = Pick<MJAISkillEntity, 'ID' | 'Name' | 'Description'>;
type AgentRow = Pick<MJAIAgentEntity, 'ID' | 'Name' | 'Description'>;

/** IDs per batched `WhereAnyOf` filter when hydrating vector-returned grounding candidates. */
const GROUNDING_ID_BATCH_SIZE = 200; // Stays well inside SQL Server and PostgreSQL parameter limits

/** Minimal reference returned by Canon's grounding vector search before readability hydration. */
export interface GroundingCandidateRef {
    readonly EntityName: SchemaGroundingTarget['EntityName'];
    readonly RecordID: string;
    readonly Score?: number;
}

/** A grounding-target read failed; the section fails (`Outcome.Retry`, no hash saved) rather than running with a partial list. */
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
 * Hydrates and filters ONLY the given vector-returned `candidates` (`<= topK * overfetchFactor`)
 * to those every reader of content may see for `groundingMode`, preserving input ranking order:
 *   - **Entities: open to every user** (loaded from in-memory `provider.Entities`).
 *   - **Alternate base views:** only when every content-reader role can read `MJ: Entity Alternate Base Views`
 *     and `Status = 'Approved'`.
 *   - **Approved queries:** only when every content-reader role can read `MJ: Queries` and run the query
 *     (no `MJ: Query Permissions` rows, or permission rows covering every content-reader role).
 *   - **Active actions (`full-canon` only):** only when every content-reader role can read `MJ: Actions`
 *     and the action has no `MJ: Action Authorizations` row.
 *   - **Active AI skills / AI agents (`full-canon` only):** only when every content-reader role can read
 *     that entity and `Status = 'Active'`.
 *
 * A failed read is logged and throws {@link GroundingTargetReadError} (fail closed).
 */
export async function FilterGroundingTargetsReadableByEveryContentReader(
    candidates: readonly GroundingCandidateRef[],
    groundingMode: ResolvedGraphOverlayConfig['GroundingMode'],
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<SchemaGroundingTarget[]> {
    if (groundingMode === 'none' || candidates.length === 0) {
        return [];
    }

    const idsByEntity = new Map<SchemaGroundingTarget['EntityName'], string[]>();
    for (const candidate of candidates) {
        const list = idsByEntity.get(candidate.EntityName) ?? [];
        list.push(candidate.RecordID);
        idsByEntity.set(candidate.EntityName, list);
    }

    const resolved = new Map<string, SchemaGroundingTarget>();
    const put = (target: SchemaGroundingTarget): void => {
        resolved.set(`${target.EntityName}::${NormalizeUUID(target.RecordID)}`, target);
    };

    // 1. Entities: metadata cache only (no DB round-trip, open to all signed-in users).
    const entityIDs = new UUIDSet(idsByEntity.get('MJ: Entities') ?? []);
    if (entityIDs.Size > 0) {
        for (const ent of provider.Entities) {
            if (entityIDs.Has(ent.ID)) {
                put({
                    EntityName: 'MJ: Entities',
                    RecordID: ent.ID,
                    Name: ent.Name,
                    Description: ent.Description,
                    SynonymsOrKeywords: [ent.BaseTable, ent.BaseView].filter((s): s is string => Boolean(s)),
                });
            }
        }
    }

    const readerRoleIDs = ContentReaderRoleIDs(provider);
    if (readerRoleIDs.length > 0) {
        const rv = RunView.FromMetadataProvider(provider);
        const readByIDs = async <T>(
            entityName: string,
            fields: string[],
            idField: string,
            ids: readonly string[],
            extraFilter?: string,
        ): Promise<T[]> => {
            const unique = [...new UUIDSet(ids)];
            const rows: T[] = [];
            for (let i = 0; i < unique.length; i += GROUNDING_ID_BATCH_SIZE) {
                const batchFilter = WhereAnyOf(idField, unique.slice(i, i + GROUNDING_ID_BATCH_SIZE));
                const combined = extraFilter ? `${extraFilter} AND (${batchFilter})` : batchFilter;
                const result = await rv.RunView<T>(
                    { EntityName: entityName, Fields: fields, ExtraFilter: combined, ResultType: 'simple' },
                    contextUser,
                );
                if (!result.Success) {
                    const message = `Graph grounding targets: reading ${entityName} failed: ${result.ErrorMessage}`;
                    LogError(message);
                    throw new GroundingTargetReadError(message);
                }
                rows.push(...(result.Results ?? []));
            }
            return rows;
        };

        // 2. Alternate base views
        const viewIDs = idsByEntity.get('MJ: Entity Alternate Base Views') ?? [];
        if (viewIDs.length > 0 && everyRoleCanRead(provider, 'MJ: Entity Alternate Base Views', readerRoleIDs)) {
            const views = await readByIDs<AlternateViewRow>(
                'MJ: Entity Alternate Base Views',
                ['ID', 'Name', 'Description', 'ViewName'],
                'ID',
                viewIDs,
                WhereEqual({ Status: 'Approved' }),
            );
            for (const abv of views) {
                put({
                    EntityName: 'MJ: Entity Alternate Base Views',
                    RecordID: abv.ID,
                    Name: abv.Name,
                    Description: abv.Description,
                    SynonymsOrKeywords: abv.ViewName ? [abv.ViewName] : [],
                });
            }
        }

        // 3. Approved queries + scoped query permissions
        const queryIDs = idsByEntity.get('MJ: Queries') ?? [];
        if (queryIDs.length > 0 && everyRoleCanRead(provider, 'MJ: Queries', readerRoleIDs)) {
            const [queries, permissions] = await Promise.all([
                readByIDs<QueryRow>('MJ: Queries', ['ID', 'Name', 'Description'], 'ID', queryIDs, WhereEqual({ Status: 'Approved' })),
                readByIDs<QueryPermissionRow>('MJ: Query Permissions', ['QueryID', 'RoleID'], 'QueryID', queryIDs),
            ]);
            const rolesByQuery = new UUIDMap<UUIDSet>();
            for (const p of permissions) {
                rolesByQuery.Set(p.QueryID, (rolesByQuery.Get(p.QueryID) ?? new UUIDSet()).Add(p.RoleID));
            }
            for (const q of queries) {
                const roles = rolesByQuery.Get(q.ID);
                if (!roles || readerRoleIDs.every((roleID) => roles.Has(roleID))) {
                    put({ EntityName: 'MJ: Queries', RecordID: q.ID, Name: q.Name, Description: q.Description });
                }
            }
        }

        // 4. Active actions, AI skills, AI agents (full-canon only)
        if (groundingMode === 'full-canon') {
            const actionIDs = idsByEntity.get('MJ: Actions') ?? [];
            if (actionIDs.length > 0 && everyRoleCanRead(provider, 'MJ: Actions', readerRoleIDs)) {
                const [actions, authorizations] = await Promise.all([
                    readByIDs<ActionRow>('MJ: Actions', ['ID', 'Name', 'Description'], 'ID', actionIDs, WhereEqual({ Status: 'Active' })),
                    readByIDs<ActionAuthorizationRow>('MJ: Action Authorizations', ['ActionID'], 'ActionID', actionIDs),
                ]);
                const restricted = new UUIDSet(authorizations.map((a) => a.ActionID));
                for (const act of actions) {
                    if (!restricted.Has(act.ID)) {
                        put({ EntityName: 'MJ: Actions', RecordID: act.ID, Name: act.Name, Description: act.Description });
                    }
                }
            }

            const skillIDs = idsByEntity.get('MJ: AI Skills') ?? [];
            if (skillIDs.length > 0 && everyRoleCanRead(provider, 'MJ: AI Skills', readerRoleIDs)) {
                const skills = await readByIDs<SkillRow>(
                    'MJ: AI Skills',
                    ['ID', 'Name', 'Description'],
                    'ID',
                    skillIDs,
                    WhereEqual({ Status: 'Active' }),
                );
                for (const skill of skills) {
                    put({ EntityName: 'MJ: AI Skills', RecordID: skill.ID, Name: skill.Name, Description: skill.Description });
                }
            }

            const agentIDs = idsByEntity.get('MJ: AI Agents') ?? [];
            if (agentIDs.length > 0 && everyRoleCanRead(provider, 'MJ: AI Agents', readerRoleIDs)) {
                const agents = await readByIDs<AgentRow>(
                    'MJ: AI Agents',
                    ['ID', 'Name', 'Description'],
                    'ID',
                    agentIDs,
                    WhereEqual({ Status: 'Active' }),
                );
                for (const agent of agents) {
                    put({ EntityName: 'MJ: AI Agents', RecordID: agent.ID, Name: agent.Name, Description: agent.Description });
                }
            }
        }
    }

    // Preserve the vector ranking order of the input candidates.
    const ordered: SchemaGroundingTarget[] = [];
    const emitted = new Set<string>();
    for (const candidate of candidates) {
        const key = `${candidate.EntityName}::${NormalizeUUID(candidate.RecordID)}`;
        if (emitted.has(key)) {
            continue;
        }
        const target = resolved.get(key);
        if (target) {
            emitted.add(key);
            ordered.push(target);
        }
    }
    return ordered;
}
