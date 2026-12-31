import {
    BaseEntity,
    IMetadataProvider,
    LogStatus,
    RunView,
    RunViewResult,
    SYSTEM_USER_ID,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    MJAIAgentPermissionEntity,
    MJAISkillPermissionEntity,
} from '@memberjunction/core-entities';
import { UUIDSet, UUIDsEqual } from '@memberjunction/global';

/**
 * Catalog agents and skills — the System-owned ones a platform release or an Open App ships — are
 * visible only to Owners unless they have a permission row. A record shipped without rows would
 * therefore disappear for everyone else, so after an install, upgrade or `mj sync push` the newly
 * added ones receive an explicit `Everyone` grant, with a warning telling the author to declare
 * permissions in metadata.
 *
 * "Newly added" is decided against a snapshot taken before the operation wrote anything. The
 * snapshot is what keeps a record an administrator locked down (by removing its grants) from being
 * opened up again, so every read here fails closed: if the snapshot or the current state cannot
 * be read completely, as the system user, nothing is granted and the caller is told why.
 */

/** Snapshot of existing `MJ: AI Agents` and `MJ: AI Skills` IDs captured before an app install/upgrade or metadata sync push. */
export interface CatalogAgentAndSkillSnapshot {
    ExistingAgentIDs: UUIDSet;
    ExistingSkillIDs: UUIDSet;
}

/** One permission row the backfill tried and failed to save. */
export interface CatalogPermissionBackfillFailure {
    EntityName: 'MJ: AI Agents' | 'MJ: AI Skills';
    ID: string;
    Name: string;
    Message: string;
}

/** Result summary of newly added catalog agents and skills that received an auto-backfilled `Everyone` grant. */
export interface CatalogPermissionBackfillResult {
    BackfilledAgents: Array<{ ID: string; Name: string }>;
    BackfilledSkills: Array<{ ID: string; Name: string }>;
    /** Grants that could not be saved; each also appears in {@link Warnings}. */
    Failures: CatalogPermissionBackfillFailure[];
    /** Set when the backfill did not run at all, with the reason (also in {@link Warnings}). */
    SkippedReason?: string;
    Warnings: string[];
}

interface AgentRow {
    ID: string;
    Name: string;
    BaseAgentID: string | null;
    OwnerUserID: string | null;
}

interface SkillRow {
    ID: string;
    Name: string;
    CreatedByUserID: string | null;
}

interface AgentPermIdRow {
    AgentID: string;
}

interface SkillPermIdRow {
    SkillID: string;
}

/** The current catalog state the backfill decides from. */
interface CatalogState {
    Agents: AgentRow[];
    Skills: SkillRow[];
    AgentsWithPermissions: UUIDSet;
    SkillsWithPermissions: UUIDSet;
}

const BACKFILL_COMMENT =
    'Auto-backfilled Everyone grant on catalog install/sync; declare explicit permissions in app metadata';

function resolveRunView(provider: IMetadataProvider): RunView | null {
    const rv =
        typeof RunView.FromMetadataProvider === 'function'
            ? RunView.FromMetadataProvider(provider)
            : new RunView();
    return typeof rv.RunViews === 'function' ? rv : null;
}

/**
 * The identity both reads and writes run as: the system user, which sees every agent, skill and
 * permission row. `contextUser` is used only when it is the system user itself (a process whose
 * well-known user source is not registered). Any other user could see a partial catalog, which
 * would make locked-down records look new, so with no system user the result is null.
 */
async function resolveCatalogUser(provider: IMetadataProvider, contextUser?: UserInfo): Promise<UserInfo | null> {
    const systemUser = await WellKnownUserSource.Instance.GetSystemUser(provider);
    if (systemUser) {
        return systemUser;
    }
    return contextUser && UUIDsEqual(contextUser.ID, SYSTEM_USER_ID) ? contextUser : null;
}

/** True when a RunViews result read successfully. */
function readSucceeded<T>(res: RunViewResult<T> | undefined): res is RunViewResult<T> {
    return !!res && res.Success === true && Array.isArray(res.Results);
}

/**
 * Captures the current set of `MJ: AI Agents` and `MJ: AI Skills` IDs before an Open App
 * install/upgrade or `mj sync push`, so the backfill afterwards only touches records added by the
 * operation. Returns null — meaning "do not backfill" — when the system user is unavailable or
 * either read fails: an incomplete snapshot would make existing records look new.
 */
export async function SnapshotExistingCatalogAgentsAndSkills(
    provider: IMetadataProvider,
    contextUser?: UserInfo,
): Promise<CatalogAgentAndSkillSnapshot | null> {
    const user = await resolveCatalogUser(provider, contextUser);
    const rv = user ? resolveRunView(provider) : null;
    if (!user || !rv) {
        return null;
    }
    const [agentsRes, skillsRes] = await rv.RunViews<{ ID: string }>(
        [
            { EntityName: 'MJ: AI Agents', Fields: ['ID'], IgnoreMaxRows: true, ResultType: 'simple' },
            { EntityName: 'MJ: AI Skills', Fields: ['ID'], IgnoreMaxRows: true, ResultType: 'simple' },
        ],
        user,
    );
    if (!readSucceeded(agentsRes) || !readSucceeded(skillsRes)) {
        return null;
    }
    return {
        ExistingAgentIDs: new UUIDSet(agentsRes.Results.map((r) => r.ID)),
        ExistingSkillIDs: new UUIDSet(skillsRes.Results.map((r) => r.ID)),
    };
}

function isCatalogOwner(ownerId: string | null | undefined): boolean {
    return ownerId == null || String(ownerId).trim().length === 0 || UUIDsEqual(ownerId, SYSTEM_USER_ID);
}

/** Reads the agents, skills and which of them have permission rows; null when any read fails. */
async function readCatalogState(rv: RunView, user: UserInfo): Promise<CatalogState | null> {
    const [agentsRes, agentPermsRes, skillsRes, skillPermsRes] = await rv.RunViews<
        AgentRow | AgentPermIdRow | SkillRow | SkillPermIdRow
    >(
        [
            { EntityName: 'MJ: AI Agents', Fields: ['ID', 'Name', 'BaseAgentID', 'OwnerUserID'], IgnoreMaxRows: true, ResultType: 'simple' },
            { EntityName: 'MJ: AI Agent Permissions', Fields: ['AgentID'], IgnoreMaxRows: true, ResultType: 'simple' },
            { EntityName: 'MJ: AI Skills', Fields: ['ID', 'Name', 'CreatedByUserID'], IgnoreMaxRows: true, ResultType: 'simple' },
            { EntityName: 'MJ: AI Skill Permissions', Fields: ['SkillID'], IgnoreMaxRows: true, ResultType: 'simple' },
        ],
        user,
    );
    if (![agentsRes, agentPermsRes, skillsRes, skillPermsRes].every((res) => readSucceeded(res))) {
        return null;
    }
    return {
        Agents: agentsRes.Results as AgentRow[],
        Skills: skillsRes.Results as SkillRow[],
        AgentsWithPermissions: new UUIDSet((agentPermsRes.Results as AgentPermIdRow[]).map((r) => r.AgentID)),
        SkillsWithPermissions: new UUIDSet((skillPermsRes.Results as SkillPermIdRow[]).map((r) => r.SkillID)),
    };
}

/** The newly added root catalog agents with no permission rows. */
function agentsNeedingGrant(state: CatalogState, snapshot: CatalogAgentAndSkillSnapshot): AgentRow[] {
    return state.Agents.filter(
        (agent) =>
            !snapshot.ExistingAgentIDs.Has(agent.ID) &&
            !(agent.BaseAgentID != null && String(agent.BaseAgentID).trim().length > 0) &&
            isCatalogOwner(agent.OwnerUserID) &&
            !state.AgentsWithPermissions.Has(agent.ID),
    );
}

/** The newly added catalog skills with no permission rows. */
function skillsNeedingGrant(state: CatalogState, snapshot: CatalogAgentAndSkillSnapshot): SkillRow[] {
    return state.Skills.filter(
        (skill) =>
            !snapshot.ExistingSkillIDs.Has(skill.ID) &&
            isCatalogOwner(skill.CreatedByUserID) &&
            !state.SkillsWithPermissions.Has(skill.ID),
    );
}

async function buildAgentGrant(provider: IMetadataProvider, user: UserInfo, agent: AgentRow): Promise<BaseEntity> {
    const perm = await provider.GetEntityObject<MJAIAgentPermissionEntity>('MJ: AI Agent Permissions', user);
    perm.NewRecord();
    perm.AgentID = agent.ID;
    perm.Type = 'Everyone';
    perm.RoleID = null;
    perm.UserID = null;
    perm.CanView = true;
    perm.CanRun = true;
    perm.CanInstantiate = true;
    perm.CanEdit = false;
    perm.CanDelete = false;
    perm.Comments = BACKFILL_COMMENT;
    return perm;
}

async function buildSkillGrant(provider: IMetadataProvider, user: UserInfo, skill: SkillRow): Promise<BaseEntity> {
    const perm = await provider.GetEntityObject<MJAISkillPermissionEntity>('MJ: AI Skill Permissions', user);
    perm.NewRecord();
    perm.SkillID = skill.ID;
    perm.Type = 'Everyone';
    perm.RoleID = null;
    perm.UserID = null;
    perm.CanView = true;
    perm.CanRun = true;
    perm.CanEdit = false;
    perm.CanDelete = false;
    perm.Comments = BACKFILL_COMMENT;
    return perm;
}

/** Saves one grant, returning null on success or the reason it failed. */
async function saveGrant(grant: BaseEntity): Promise<string | null> {
    try {
        return (await grant.Save()) ? null : grant.LatestResult?.CompleteMessage || 'the save was refused without a reason';
    } catch (err: unknown) {
        return err instanceof Error ? err.message : String(err);
    }
}

/** Records one outcome on the result and reports it through `warn`. */
function recordOutcome(
    out: CatalogPermissionBackfillResult,
    entityName: CatalogPermissionBackfillFailure['EntityName'],
    record: { ID: string; Name: string },
    failure: string | null,
    warn: (message: string) => void,
): void {
    const isAgent = entityName === 'MJ: AI Agents';
    const label = isAgent ? 'AI Agent' : 'AI Skill';
    let message: string;
    if (failure) {
        out.Failures.push({ EntityName: entityName, ID: record.ID, Name: record.Name, Message: failure });
        message = `Could not add an Everyone grant for newly added catalog ${label} '${record.Name}' (${record.ID}); only Owners can reach it until it is granted: ${failure}`;
    } else {
        (isAgent ? out.BackfilledAgents : out.BackfilledSkills).push({ ID: record.ID, Name: record.Name });
        const flags = isAgent ? 'CanView/CanRun/CanInstantiate' : 'CanView/CanRun';
        message = `[DEPRECATION] Auto-backfilled Everyone (${flags}) permission for newly added catalog ${label} '${record.Name}' (${record.ID}). Declare explicit MJ: ${label} Permissions in app metadata.`;
    }
    out.Warnings.push(message);
    warn(message);
}

/** Records why the backfill did not run. */
function skipBackfill(out: CatalogPermissionBackfillResult, reason: string, warn: (message: string) => void): CatalogPermissionBackfillResult {
    const message = `Catalog permission backfill skipped: ${reason} No Everyone grants were added; agents and skills added by this operation without permission rows are visible only to Owners until granted.`;
    out.SkippedReason = reason;
    out.Warnings.push(message);
    warn(message);
    return out;
}

/**
 * After an Open App install/upgrade or `mj sync push`, inserts an explicit `Type = 'Everyone'`
 * permission row for each newly added root catalog agent (`BaseAgentID IS NULL` and
 * `OwnerUserID IS NULL | SYSTEM_USER_ID`) and catalog skill (`CreatedByUserID IS NULL |
 * SYSTEM_USER_ID`) that was NOT in `preSnapshot` and has zero permission rows, and returns a
 * deprecation warning naming each one. Skips entirely, with a warning, when the snapshot is
 * missing, the system user is unavailable, or the current state cannot be read; a grant that fails
 * to save is reported in `Failures` and `Warnings`.
 */
export async function BackfillNewlyAddedCatalogAgentAndSkillPermissions(
    provider: IMetadataProvider,
    preSnapshot: CatalogAgentAndSkillSnapshot | null,
    contextUser?: UserInfo,
    logWarn?: (message: string) => void,
): Promise<CatalogPermissionBackfillResult> {
    const out: CatalogPermissionBackfillResult = { BackfilledAgents: [], BackfilledSkills: [], Failures: [], Warnings: [] };
    const warn = logWarn ?? LogStatus;
    if (!preSnapshot) {
        return skipBackfill(out, 'the catalog could not be read before the operation, so new records cannot be told apart from existing ones.', warn);
    }
    const user = await resolveCatalogUser(provider, contextUser);
    const rv = user ? resolveRunView(provider) : null;
    if (!user || !rv) {
        return skipBackfill(out, 'the system user is not available to read the catalog.', warn);
    }
    const state = await readCatalogState(rv, user);
    if (!state) {
        return skipBackfill(out, 'the catalog agents, skills or their permission rows could not be read.', warn);
    }
    for (const agent of agentsNeedingGrant(state, preSnapshot)) {
        recordOutcome(out, 'MJ: AI Agents', agent, await saveGrant(await buildAgentGrant(provider, user, agent)), warn);
    }
    for (const skill of skillsNeedingGrant(state, preSnapshot)) {
        recordOutcome(out, 'MJ: AI Skills', skill, await saveGrant(await buildSkillGrant(provider, user, skill)), warn);
    }
    return out;
}

/**
 * {@link SnapshotExistingCatalogAgentsAndSkills} for the install and upgrade paths, where nothing
 * about the permission backfill may fail the operation: an error becomes a null snapshot (so the
 * backfill later skips with a warning) and is reported through `warn`.
 */
export async function TrySnapshotExistingCatalogAgentsAndSkills(
    provider: IMetadataProvider | undefined,
    contextUser: UserInfo | undefined,
    warn: (message: string) => void,
): Promise<CatalogAgentAndSkillSnapshot | null> {
    if (!provider) {
        return null;
    }
    try {
        return await SnapshotExistingCatalogAgentsAndSkills(provider, contextUser);
    } catch (err: unknown) {
        warn(`Could not read the catalog agents and skills before the operation: ${err instanceof Error ? err.message : String(err)}`);
        return null;
    }
}

/**
 * {@link BackfillNewlyAddedCatalogAgentAndSkillPermissions} for the install and upgrade paths:
 * never throws, and returns every warning it produced (including an unexpected error) so the
 * caller can put them on its result. `note`, when given, is appended as a further warning.
 */
export async function TryBackfillNewlyAddedCatalogAgentAndSkillPermissions(
    provider: IMetadataProvider | undefined,
    preSnapshot: CatalogAgentAndSkillSnapshot | null,
    contextUser: UserInfo | undefined,
    warn: (message: string) => void,
    note?: string,
): Promise<string[]> {
    if (!provider) {
        return [];
    }
    const warnings: string[] = [];
    try {
        const result = await BackfillNewlyAddedCatalogAgentAndSkillPermissions(provider, preSnapshot, contextUser, warn);
        warnings.push(...result.Warnings);
    } catch (err: unknown) {
        const message = `Catalog permission backfill failed: ${err instanceof Error ? err.message : String(err)}. No Everyone grants were added for newly added agents or skills.`;
        warnings.push(message);
        warn(message);
    }
    if (note) {
        warnings.push(note);
        warn(note);
    }
    return warnings;
}

/**
 * The warning for an install or upgrade that continues an earlier, interrupted attempt. That
 * attempt may already have run the app's migrations, so the agents and skills they added were in
 * the catalog before this attempt's snapshot, look existing, and get no `Everyone` grant. Nothing
 * recorded with the app says which records the earlier attempt added, so rather than guess (and
 * risk opening up a record an administrator locked down) they are left without a grant and named
 * here as something to check. Returns undefined when there was no earlier attempt.
 */
export function CatalogSnapshotTakenAfterPriorAttemptNote(continuesPriorAttempt: boolean, appName: string): string | undefined {
    if (!continuesPriorAttempt) {
        return undefined;
    }
    return (
        `'${appName}' continued an earlier attempt that may already have applied its migrations, so catalog agents or skills ` +
        `that attempt added were not given an automatic Everyone grant. Any agent or skill the app ships without permission ` +
        `rows is visible only to Owners until granted — check its sharing settings.`
    );
}
