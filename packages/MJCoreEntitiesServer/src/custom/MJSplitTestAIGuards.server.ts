import {
    BaseEntity,
    BaseEntityResult,
    EntityDeleteOptions,
    EntitySaveOptions,
    IMetadataProvider,
    IRunViewProvider,
    RunView,
    ServerOperationScopeManager,
} from '@memberjunction/core';
import {
    MJSplitTestEntity,
    MJSplitTestGoalEntity,
    MJSplitTestSnapshotEntity,
    MJSplitTestVariantEntity,
} from '@memberjunction/core-entities';
import { IsValidUUID, RegisterClass } from '@memberjunction/global';

export const AI_CANARY_CONTROL_OPERATIONS: readonly string[] = Object.freeze([
    'Testing.CreateCanaryDraft',
    'Testing.ControlCanary',
]);

export const AI_CANARY_SCORING_OPERATIONS: readonly string[] = Object.freeze([
    'Testing.CreateCanaryDraft',
    'Testing.ControlCanary',
    'AIExperimentScoring.RecordScore',
]);

export const AI_CANARY_SNAPSHOT_OPERATIONS: readonly string[] = Object.freeze([
    'Testing.ControlCanary',
    'AIExperimentScoring.RecordScore',
]);

const AI_EXPERIMENT_MANAGED_BY = 'AIExperimentScoring' as const;

type PlainJsonRecord = Record<string, unknown>;

function parseConfigObject(raw: unknown): { ok: true; value: PlainJsonRecord | null } | { ok: false } {
    if (raw === null || raw === undefined) return { ok: true, value: null };
    if (typeof raw === 'string') {
        const trimmed = raw.trim();
        if (trimmed.length === 0) return { ok: true, value: null };
        try {
            const parsed: unknown = JSON.parse(trimmed);
            if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
                return { ok: false };
            }
            return { ok: true, value: parsed as PlainJsonRecord };
        } catch {
            return { ok: false };
        }
    }
    if (typeof raw === 'object' && !Array.isArray(raw)) {
        return { ok: true, value: raw as PlainJsonRecord };
    }
    return { ok: false };
}

function hasCustomManagedBy(config: PlainJsonRecord | null): boolean {
    if (!config) return false;
    if (config['managedBy'] === AI_EXPERIMENT_MANAGED_BY) return true;
    const custom = config['Custom'];
    if (typeof custom === 'object' && custom !== null && !Array.isArray(custom)) {
        return (custom as PlainJsonRecord)['ManagedBy'] === AI_EXPERIMENT_MANAGED_BY;
    }
    return false;
}

function hasAIExperiment(raw: unknown): boolean {
    const parsed = parseConfigObject(raw);
    if (!parsed.ok) return false;
    return parsed.value !== null && parsed.value['aiExperiment'] !== undefined && parsed.value['aiExperiment'] !== null;
}

function hasAIOverride(raw: unknown): boolean {
    const parsed = parseConfigObject(raw);
    if (!parsed.ok) return false;
    return parsed.value !== null && parsed.value['aiOverride'] !== undefined && parsed.value['aiOverride'] !== null;
}

function hasAIManagedGoal(raw: unknown): boolean {
    const parsed = parseConfigObject(raw);
    if (!parsed.ok) return false;
    if (!parsed.value) return false;
    return (
        hasCustomManagedBy(parsed.value) ||
        (parsed.value['oracleScoring'] !== undefined && parsed.value['oracleScoring'] !== null)
    );
}

function hasAIManagedSnapshot(raw: unknown, evaluatedDenominator: unknown): boolean {
    if (evaluatedDenominator !== null && evaluatedDenominator !== undefined) return true;
    const parsed = parseConfigObject(raw);
    if (!parsed.ok) return false;
    return hasCustomManagedBy(parsed.value);
}

function getPersistedAndProposed(entity: BaseEntity, fieldName: string): { persisted: unknown; proposed: unknown } {
    const field = entity.GetFieldByName(fieldName);
    if (!field) return { persisted: null, proposed: null };
    return {
        persisted: entity.IsSaved ? (field.Dirty ? field.OldValue : field.Value) : null,
        proposed: field.Value,
    };
}

function hasAuthorizedScope(entityName: string, allowedOps: readonly string[], entity: BaseEntity): boolean {
    return ServerOperationScopeManager.Instance.IsOperationActive(allowedOps, entityName, entity.ContextCurrentUser);
}

function pushValidationError(entity: BaseEntity, message: string): false {
    if (!entity.LatestResult) {
        const result = new BaseEntityResult();
        result.Success = false;
        result.Message = message;
        result.Errors.push({
            Source: entity.EntityInfo?.Name ?? 'SplitTestGuard',
            Message: message,
            Type: 'Failure',
        });
        entity.ResultHistory.push(result);
    } else {
        entity.LatestResult.Success = false;
        entity.LatestResult.Message = message;
        entity.LatestResult.Errors.push({
            Source: entity.EntityInfo?.Name ?? 'SplitTestGuard',
            Message: message,
            Type: 'Failure',
        });
    }
    return false;
}

function isMetadataProvider(provider: unknown): provider is IMetadataProvider {
    return Boolean(provider && typeof provider === 'object' && 'GetEntityObject' in provider && 'Entities' in provider);
}

function isRunViewProvider(provider: unknown): provider is IRunViewProvider {
    return Boolean(provider && typeof provider === 'object' && 'RunView' in provider);
}

interface AuthoritativeSnapshotRow {
    SplitTestID: string | null;
    Configuration: string | null;
    EvaluatedDenominator: number | null;
}

/**
 * Loads the persisted `MJ: Split Test Snapshots` row directly from the database (`BypassCache: true`).
 * Required because `MJ: Split Test Snapshots` disables change tracking, so client-supplied
 * `OldValues___` must never be trusted as persisted state.
 */
async function loadAuthoritativeSnapshot(
    entity: BaseEntity,
): Promise<{ ok: true; row: AuthoritativeSnapshotRow } | { ok: false }> {
    const provider = entity.ProviderToUse;
    const rawId = entity.GetFieldByName('ID')?.Value;
    if (!isRunViewProvider(provider) || typeof rawId !== 'string' || !IsValidUUID(rawId)) {
        return { ok: false };
    }
    try {
        const res = await new RunView(provider).RunView<AuthoritativeSnapshotRow>(
            {
                EntityName: 'MJ: Split Test Snapshots',
                ExtraFilter: `ID='${rawId}'`,
                Fields: ['SplitTestID', 'Configuration', 'EvaluatedDenominator'],
                ResultType: 'simple',
                MaxRows: 1,
                BypassCache: true,
            },
            entity.ContextCurrentUser,
        );
        if (!res.Success || !res.Results || res.Results.length === 0) {
            return { ok: false };
        }
        const row = res.Results[0];
        // RunView silently omits FLS-denied fields even with explicit Fields + BypassCache: true.
        // Require all three own properties so legitimate SQL NULL is distinguished from an omitted field.
        if (
            !row ||
            typeof row !== 'object' ||
            !Object.prototype.hasOwnProperty.call(row, 'SplitTestID') ||
            !Object.prototype.hasOwnProperty.call(row, 'Configuration') ||
            !Object.prototype.hasOwnProperty.call(row, 'EvaluatedDenominator')
        ) {
            return { ok: false };
        }
        return { ok: true, row };
    } catch {
        return { ok: false };
    }
}

async function isParentSplitTestAICanary(entity: BaseEntity, splitTestId: string | null | undefined): Promise<boolean> {
    if (typeof splitTestId !== 'string' || splitTestId.trim().length === 0) {
        // Fail closed when a saved child row lacks a verifiable parent SplitTestID.
        return entity.IsSaved;
    }
    const provider = entity.ProviderToUse;
    if (!isMetadataProvider(provider)) {
        // Fail closed when the provider cannot load the parent split test to verify non-AI status.
        return true;
    }
    try {
        const parent = await provider.GetEntityObject<MJSplitTestEntity>('MJ: Split Tests', entity.ContextCurrentUser);
        const loaded = await parent.Load(splitTestId);
        if (!loaded) {
            // Fail closed when Load() returns false (missing/unreadable parent cannot be proven non-AI).
            return true;
        }
        return hasAIExperiment(parent.Configuration);
    } catch {
        // Fail closed on parent lookup failure so transient or permission errors cannot bypass AI-canary guards.
        return true;
    }
}

async function touchesParentAICanary(
    entity: BaseEntity,
    persistedIdOverride?: string | null,
): Promise<boolean> {
    const { persisted, proposed } = getPersistedAndProposed(entity, 'SplitTestID');
    const persistedId =
        persistedIdOverride !== undefined
            ? persistedIdOverride
            : typeof persisted === 'string'
              ? persisted
              : null;
    const proposedId = typeof proposed === 'string' ? proposed : null;
    if (entity.IsSaved || persistedId) {
        if (await isParentSplitTestAICanary(entity, persistedId)) return true;
    }
    if (proposedId && proposedId !== persistedId) {
        return isParentSplitTestAICanary(entity, proposedId);
    }
    if (!entity.IsSaved && !persistedId && proposedId) {
        return isParentSplitTestAICanary(entity, proposedId);
    }
    return false;
}

/**
 * Guards AI-canary `MJ: Split Tests` rows against unauthorized creation, activation,
 * configuration mutation, removal of `aiExperiment` markers, or deletion outside
 * authorized server operations (`Testing.CreateCanaryDraft` / `Testing.ControlCanary`).
 * Ordinary non-AI split tests remain unaffected.
 */
@RegisterClass(BaseEntity, 'MJ: Split Tests')
export class MJSplitTestEntityServer extends MJSplitTestEntity {
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        // Flush pending in-place edits from retained ConfigurationObject references before reading raw Configuration.
        this.FlushJSONFieldObjects();
        const { persisted, proposed } = getPersistedAndProposed(this, 'Configuration');
        const touchesAI = hasAIExperiment(persisted) || hasAIExperiment(proposed);
        if (touchesAI && !hasAuthorizedScope('MJ: Split Tests', AI_CANARY_CONTROL_OPERATIONS, this)) {
            return pushValidationError(
                this,
                'AI-canary split tests (Configuration.aiExperiment) require an authorized server operation (Testing.CreateCanaryDraft or Testing.ControlCanary).',
            );
        }
        return super.Save(options);
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const { persisted } = getPersistedAndProposed(this, 'Configuration');
        if (hasAIExperiment(persisted) && !hasAuthorizedScope('MJ: Split Tests', AI_CANARY_CONTROL_OPERATIONS, this)) {
            return pushValidationError(
                this,
                'AI-canary split tests (Configuration.aiExperiment) cannot be deleted outside an authorized server operation.',
            );
        }
        return super.Delete(options);
    }
}

/**
 * Guards AI-canary `MJ: Split Test Variants` rows (`aiOverride` marker addition/edit/removal
 * or any mutation under an AI-canary parent test) outside authorized server operations.
 */
@RegisterClass(BaseEntity, 'MJ: Split Test Variants')
export class MJSplitTestVariantEntityServer extends MJSplitTestVariantEntity {
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        this.FlushJSONFieldObjects();
        const { persisted, proposed } = getPersistedAndProposed(this, 'Configuration');
        const touchesAI =
            hasAIOverride(persisted) ||
            hasAIOverride(proposed) ||
            (await touchesParentAICanary(this));
        if (touchesAI && !hasAuthorizedScope('MJ: Split Test Variants', AI_CANARY_CONTROL_OPERATIONS, this)) {
            return pushValidationError(
                this,
                'AI-canary split test variants (Configuration.aiOverride or child of an AI-canary test) require an authorized server operation.',
            );
        }
        return super.Save(options);
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const { persisted } = getPersistedAndProposed(this, 'Configuration');
        const touchesAI = hasAIOverride(persisted) || (await touchesParentAICanary(this));
        if (touchesAI && !hasAuthorizedScope('MJ: Split Test Variants', AI_CANARY_CONTROL_OPERATIONS, this)) {
            return pushValidationError(
                this,
                'AI-canary split test variants cannot be deleted outside an authorized server operation.',
            );
        }
        return super.Delete(options);
    }
}

/**
 * Guards AI-managed `MJ: Split Test Goals` rows (`managedBy: 'AIExperimentScoring'`,
 * `Custom.ManagedBy: 'AIExperimentScoring'`, `oracleScoring`, marker removal, or child of
 * an AI-canary parent test) outside authorized server operations.
 */
@RegisterClass(BaseEntity, 'MJ: Split Test Goals')
export class MJSplitTestGoalEntityServer extends MJSplitTestGoalEntity {
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        this.FlushJSONFieldObjects();
        const { persisted, proposed } = getPersistedAndProposed(this, 'Configuration');
        const touchesAI =
            hasAIManagedGoal(persisted) ||
            hasAIManagedGoal(proposed) ||
            (await touchesParentAICanary(this));
        if (touchesAI && !hasAuthorizedScope('MJ: Split Test Goals', AI_CANARY_SCORING_OPERATIONS, this)) {
            return pushValidationError(
                this,
                'AI-managed split test goals (managedBy/oracleScoring or child of an AI-canary test) require an authorized server operation.',
            );
        }
        return super.Save(options);
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const { persisted } = getPersistedAndProposed(this, 'Configuration');
        const touchesAI = hasAIManagedGoal(persisted) || (await touchesParentAICanary(this));
        if (touchesAI && !hasAuthorizedScope('MJ: Split Test Goals', AI_CANARY_SCORING_OPERATIONS, this)) {
            return pushValidationError(
                this,
                'AI-managed split test goals cannot be deleted outside an authorized server operation.',
            );
        }
        return super.Delete(options);
    }
}

/**
 * Guards AI-managed `MJ: Split Test Snapshots` rows (`managedBy: 'AIExperimentScoring'`,
 * `Custom.ManagedBy: 'AIExperimentScoring'`, non-null `EvaluatedDenominator`, marker removal,
 * or child of an AI-canary parent test) outside authorized server operations.
 * Because `MJ: Split Test Snapshots` disables change tracking, persisted state on update/delete
 * is always hydrated authoritatively from the database (`BypassCache: true`).
 */
@RegisterClass(BaseEntity, 'MJ: Split Test Snapshots')
export class MJSplitTestSnapshotEntityServer extends MJSplitTestSnapshotEntity {
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        this.FlushJSONFieldObjects();
        const authorized = hasAuthorizedScope('MJ: Split Test Snapshots', AI_CANARY_SNAPSHOT_OPERATIONS, this);
        const cfg = getPersistedAndProposed(this, 'Configuration');
        const denom = getPersistedAndProposed(this, 'EvaluatedDenominator');

        let persistedCfg: unknown = null;
        let persistedDenom: unknown = null;
        let persistedSplitTestId: string | null | undefined = undefined;
        if (this.IsSaved) {
            const loaded = await loadAuthoritativeSnapshot(this);
            if (!loaded.ok) {
                if (!authorized) {
                    return pushValidationError(
                        this,
                        'Unable to verify authoritative persisted state for MJ: Split Test Snapshots; failing closed.',
                    );
                }
            } else {
                persistedCfg = loaded.row.Configuration;
                persistedDenom = loaded.row.EvaluatedDenominator;
                persistedSplitTestId = loaded.row.SplitTestID;
            }
        }

        const touchesAI =
            hasAIManagedSnapshot(persistedCfg, persistedDenom) ||
            hasAIManagedSnapshot(cfg.proposed, denom.proposed) ||
            (await touchesParentAICanary(this, persistedSplitTestId));
        if (touchesAI && !authorized) {
            return pushValidationError(
                this,
                'AI-managed split test snapshots (managedBy/EvaluatedDenominator or child of an AI-canary test) require an authorized server operation.',
            );
        }
        return super.Save(options);
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const authorized = hasAuthorizedScope('MJ: Split Test Snapshots', AI_CANARY_SNAPSHOT_OPERATIONS, this);
        const loaded = await loadAuthoritativeSnapshot(this);
        if (!loaded.ok) {
            if (!authorized) {
                return pushValidationError(
                    this,
                    'Unable to verify authoritative persisted state for MJ: Split Test Snapshots; failing closed.',
                );
            }
            return super.Delete(options);
        }

        const touchesAI =
            hasAIManagedSnapshot(loaded.row.Configuration, loaded.row.EvaluatedDenominator) ||
            (await touchesParentAICanary(this, loaded.row.SplitTestID));
        if (touchesAI && !authorized) {
            return pushValidationError(
                this,
                'AI-managed split test snapshots cannot be deleted outside an authorized server operation.',
            );
        }
        return super.Delete(options);
    }
}
