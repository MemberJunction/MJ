/**
 * @fileoverview Server-side `BaseRemotableOperation` implementation for `Entity.BulkExecuteFieldRules`.
 *
 * Built directly on top of MemberJunction's hardened Record Set Processing engine
 * (`RecordSetProcessor` + `FieldRulesProcessor` + `GenericProcessRunTracker` + `EntityFieldRules`):
 * - Enforces active, non-scope-limited principal + `Bulk Edit:*` capability hierarchy & row caps
 * - Enforces entity `AllowUpdateAPI`, `EntityPermission.CanUpdate`, and full FLS (`EntityFieldRules.Validate`)
 * - Issues & verifies short-lived HMAC-SHA256 `PreviewToken` bound to `(userId, entityName, ruleSet, recordKeys)`
 *   enforcing mandatory Dry-Run Preview above threshold or on non-static rules
 * - Writes an `MJ: Process Runs` audit row (`RecordProcessID = templateId ?? NULL`, `StartedByUserID = user.ID`)
 * - Streams live RO-3 progress notifications via `context.emitProgress(...)`
 *
 * @module @memberjunction/server
 */

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
    BaseRemotableOperation,
    EntityFieldRules,
    type EntityInfo,
    type IMetadataProvider,
    type RemoteOpServerContext,
    UserInfo,
} from '@memberjunction/core';
import {
    GetGlobalObjectStore,
    NormalizeUUID,
    RegisterClass,
    type FieldChange,
    type FieldRuleSet,
} from '@memberjunction/global';
import {
    FieldRulesProcessor,
    GenericProcessRunTracker,
    NoOpTracker,
    RecordSetProcessor,
} from '@memberjunction/record-set-processor';
import {
    ArraySource,
    type FieldRulesResultPayload,
    type IProcessRunTracker,
    type ProcessCursor,
    type ProcessRunMeta,
    type ProcessRunSummary,
    type RecordRef,
    type RecordResult,
    type RunCounts,
    type RunHandle,
} from '@memberjunction/record-set-processor-base';
import {
    BulkEditAuthPolicy,
    ENTITY_BULK_EXECUTE_FIELD_RULES_KEY,
    EntityBulkExecuteFieldRulesOperation,
    MAX_BULK_EDIT_RECORDS,
    MAX_REMOTE_BULK_UPDATE_RECORDS,
    type BulkExecuteFieldRulesDiffRow,
    type BulkExecuteFieldRulesInput,
    type BulkExecuteFieldRulesOutput,
} from '@memberjunction/viewing-core';
import { IsScopeLimitedPrincipal } from '../auth/scopeLimitedPrincipal.js';

const PREVIEW_TOKEN_SECRET_STORE_KEY = '__MJ_BULK_EDIT_PREVIEW_TOKEN_SECRET__';
const PREVIEW_TOKEN_TTL_MS = 15 * 60 * 1000; // 15-minute validity window for a signed Dry-Run Preview confirmation token
const ESTIMATED_AI_TOKENS_PER_PROMPT_ROW = 800; // Conservative per-row token estimate for pre-flight AI prompt rule budgets
const ESTIMATED_AI_USD_PER_PROMPT_ROW = 0.002; // Conservative per-row USD estimate when prompt pricing metadata is unavailable

function getPreviewTokenSecret(): string {
    const envSecret = process.env['MJ_BULK_EDIT_PREVIEW_SECRET'];
    if (envSecret && envSecret.trim().length >= 16) {
        return envSecret.trim();
    }
    const store = GetGlobalObjectStore();
    if (typeof store[PREVIEW_TOKEN_SECRET_STORE_KEY] !== 'string') {
        store[PREVIEW_TOKEN_SECRET_STORE_KEY] = randomBytes(32).toString('hex');
    }
    return store[PREVIEW_TOKEN_SECRET_STORE_KEY] as string;
}

function canonicalSha256(value: unknown): string {
    return createHash('sha256').update(JSON.stringify(value), 'utf8').digest('hex');
}

function normalizeRecordKeys(rawKeys: readonly string[]): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of rawKeys) {
        const trimmed = typeof raw === 'string' ? raw.trim() : '';
        if (trimmed && !seen.has(trimmed)) {
            seen.add(trimmed);
            out.push(trimmed);
        }
    }
    return out;
}

function signPreviewToken(
    userId: string,
    entityName: string,
    ruleSet: FieldRuleSet,
    recordKeys: readonly string[],
    expiresAtMs: number,
): string {
    const sortedKeys = [...recordKeys].sort();
    const payload = [
        NormalizeUUID(userId),
        entityName.trim().toLowerCase(),
        canonicalSha256(ruleSet),
        canonicalSha256(sortedKeys),
        String(expiresAtMs),
    ].join('|');
    const sig = createHmac('sha256', getPreviewTokenSecret()).update(payload, 'utf8').digest('hex');
    return `${expiresAtMs}.${sig}`;
}

function verifyPreviewToken(
    token: string | undefined,
    userId: string,
    entityName: string,
    ruleSet: FieldRuleSet,
    recordKeys: readonly string[],
): boolean {
    if (!token || typeof token !== 'string') return false;
    const dot = token.indexOf('.');
    if (dot <= 0) return false;
    const expiresAtMs = Number(token.slice(0, dot));
    const providedHex = token.slice(dot + 1);
    if (!Number.isFinite(expiresAtMs) || expiresAtMs < Date.now()) return false;

    const expected = signPreviewToken(userId, entityName, ruleSet, recordKeys, expiresAtMs);
    const expectedHex = expected.slice(expected.indexOf('.') + 1);
    const a = Buffer.from(providedHex, 'utf8');
    const b = Buffer.from(expectedHex, 'utf8');
    return a.length === b.length && timingSafeEqual(a, b);
}

function resolveBatchSize(requested?: number): number {
    if (typeof requested !== 'number' || !Number.isFinite(requested) || requested <= 0) {
        return MAX_BULK_EDIT_RECORDS;
    }
    return Math.min(MAX_BULK_EDIT_RECORDS, Math.max(1, Math.floor(requested)));
}

function estimateAiUsage(ruleSet: FieldRuleSet, recordCount: number): { Tokens?: number; CostUsd?: number } {
    const promptRules = ruleSet.Rules.filter((r) => r.Source.Kind === 'prompt').length;
    if (promptRules === 0) return {};
    return {
        Tokens: promptRules * recordCount * ESTIMATED_AI_TOKENS_PER_PROMPT_ROW,
        CostUsd: Number((promptRules * recordCount * ESTIMATED_AI_USD_PER_PROMPT_ROW).toFixed(4)),
    };
}

/**
 * Delegating tracker wrapper that forwards persistence to `GenericProcessRunTracker` (writing
 * `MJ: Process Runs` with `RecordProcessID = templateId ?? NULL` and `StartedByUserID = user.ID`)
 * while collecting per-record `FieldRulesResultPayload` diffs in memory for the RO response.
 */
class CollectingProcessRunTracker implements IProcessRunTracker {
    public readonly RecordedOutcomes: Array<{ Record: RecordRef; Result: RecordResult }> = [];

    constructor(private readonly inner: IProcessRunTracker) {}

    public BeginRun(meta: ProcessRunMeta, contextUser: UserInfo, provider?: IMetadataProvider): Promise<RunHandle> {
        return this.inner.BeginRun(meta, contextUser, provider);
    }

    public async RecordResult(
        handle: RunHandle,
        record: RecordRef,
        result: RecordResult,
        contextUser: UserInfo,
        provider?: IMetadataProvider,
    ): Promise<void> {
        this.RecordedOutcomes.push({ Record: record, Result: result });
        await this.inner.RecordResult(handle, record, result, contextUser, provider);
    }

    public Checkpoint(
        handle: RunHandle,
        cursor: ProcessCursor,
        counts: RunCounts,
        contextUser: UserInfo,
        provider?: IMetadataProvider,
    ): Promise<boolean> {
        return this.inner.Checkpoint(handle, cursor, counts, contextUser, provider);
    }

    public CompleteRun(
        handle: RunHandle,
        summary: ProcessRunSummary,
        contextUser: UserInfo,
        provider?: IMetadataProvider,
    ): Promise<void> {
        return this.inner.CompleteRun(handle, summary, contextUser, provider);
    }

    public LoadResumeCursor(
        handle: RunHandle,
        contextUser: UserInfo,
        provider?: IMetadataProvider,
    ): Promise<ProcessCursor | undefined> {
        return this.inner.LoadResumeCursor(handle, contextUser, provider);
    }
}

function mapOutcomesToDiffs(
    outcomes: readonly { Record: RecordRef; Result: RecordResult }[],
): { Diffs: BulkExecuteFieldRulesDiffRow[]; ChangedRecordCount: number; FailedRecordKeys: string[] } {
    const diffs: BulkExecuteFieldRulesDiffRow[] = [];
    const failedKeys: string[] = [];
    let changedRecords = 0;

    for (const { Record: rec, Result: res } of outcomes) {
        const payload = res.ResultPayload as FieldRulesResultPayload | undefined;
        if (res.Status === 'Failed') {
            failedKeys.push(rec.RecordID);
        }
        const changes: readonly FieldChange[] = payload?.Changes ?? [];
        if (changes.length === 0) {
            if (res.Status === 'Failed') {
                diffs.push({
                    RecordKey: rec.RecordID,
                    RecordDisplayName: rec.RecordID,
                    FieldName: '*',
                    OldValue: null,
                    NewValue: null,
                    Status: 'error',
                    Message: res.ErrorMessage ?? 'Record processing failed',
                });
            }
            continue;
        }

        let recordHasChange = false;
        for (const ch of changes) {
            const status: BulkExecuteFieldRulesDiffRow['Status'] = ch.Error
                ? 'error'
                : ch.SkipReason
                  ? 'skipped'
                  : ch.Changed
                    ? 'ready'
                    : 'unchanged';
            if (status === 'ready') recordHasChange = true;
            diffs.push({
                RecordKey: rec.RecordID,
                RecordDisplayName: rec.RecordID,
                FieldName: ch.Field,
                OldValue: ch.OldValue,
                NewValue: ch.NewValue,
                Status: status,
                Message: ch.Error ?? ch.SkipReason,
            });
        }
        if (recordHasChange) changedRecords++;
    }

    return { Diffs: diffs, ChangedRecordCount: changedRecords, FailedRecordKeys: failedKeys };
}

function buildTracker(provider: IMetadataProvider): CollectingProcessRunTracker {
    const hasProcessRunsEntity = Boolean(provider.EntityByName('MJ: Process Runs'));
    const inner: IProcessRunTracker = hasProcessRunsEntity ? new GenericProcessRunTracker() : new NoOpTracker();
    return new CollectingProcessRunTracker(inner);
}

/**
 * Server-side Remote Operation implementing `Entity.BulkExecuteFieldRules`.
 */
@RegisterClass(BaseRemotableOperation, ENTITY_BULK_EXECUTE_FIELD_RULES_KEY)
export class EntityBulkExecuteFieldRulesServerOperation extends EntityBulkExecuteFieldRulesOperation {
    public override async GetScopeResourceIds(input: BulkExecuteFieldRulesInput): Promise<string[]> {
        const entityName = typeof input?.EntityName === 'string' ? input.EntityName.trim() : '';
        return entityName.length > 0 ? [entityName] : [];
    }

    protected override async Authorize(
        input: BulkExecuteFieldRulesInput,
        user: UserInfo,
        context?: RemoteOpServerContext,
    ): Promise<boolean> {
        if (!user || !user.ID || user.IsActive === false) return false;
        if (IsScopeLimitedPrincipal(user)) return false;
        if (!input || typeof input.EntityName !== 'string' || input.EntityName.trim().length === 0) return false;
        if (input.Mode !== 'preview' && input.Mode !== 'apply') return false;
        if (!Array.isArray(input.RecordKeys) || input.RecordKeys.length === 0) return false;
        if (input.RecordKeys.length > MAX_REMOTE_BULK_UPDATE_RECORDS) return false;
        if (!input.RuleSet || !Array.isArray(input.RuleSet.Rules) || input.RuleSet.Rules.length === 0) return false;

        const provider = context?.provider;
        if (!provider) return false;

        const authCheck = BulkEditAuthPolicy.CheckRuleSetAuthorization(
            input.RuleSet,
            input.RecordKeys.length,
            user,
            provider,
        );
        return authCheck.Authorized;
    }

    protected override async InternalExecute(
        input: BulkExecuteFieldRulesInput,
        provider: IMetadataProvider,
        user: UserInfo,
        context: RemoteOpServerContext,
    ): Promise<BulkExecuteFieldRulesOutput> {
        const entityInfo = provider.EntityByName(input.EntityName.trim());
        const dedupedKeys = normalizeRecordKeys(input.RecordKeys);

        if (!entityInfo) {
            return this.failureOutput(input.Mode, dedupedKeys.length, `Entity "${input.EntityName}" was not found in metadata.`);
        }

        const validation = EntityFieldRules.Validate(entityInfo.Name, input.RuleSet, provider, user);
        if (!validation.Valid) {
            return {
                ...this.failureOutput(input.Mode, dedupedKeys.length, validation.Errors[0] ?? 'Field rules validation failed.'),
                ValidationErrors: validation.Errors,
            };
        }

        const capabilities = BulkEditAuthPolicy.ResolveCapabilities(entityInfo, user, provider);
        const requiresPreview = BulkEditAuthPolicy.RequiresDryRunPreview(dedupedKeys.length, input.RuleSet, capabilities);

        if (input.Mode === 'apply' && requiresPreview) {
            const tokenValid = verifyPreviewToken(
                input.PreviewToken,
                user.ID,
                entityInfo.Name,
                input.RuleSet,
                dedupedKeys,
            );
            if (!tokenValid) {
                return this.failureOutput(
                    'apply',
                    dedupedKeys.length,
                    'A fresh, valid Dry-Run Preview confirmation token is required before applying these rules.',
                );
            }
        }

        return this.executeWithRecordSetProcessor(entityInfo, dedupedKeys, input, provider, user, context);
    }

    private async executeWithRecordSetProcessor(
        entityInfo: EntityInfo,
        dedupedKeys: readonly string[],
        input: BulkExecuteFieldRulesInput,
        provider: IMetadataProvider,
        user: UserInfo,
        context: RemoteOpServerContext,
    ): Promise<BulkExecuteFieldRulesOutput> {
        const isPreview = input.Mode === 'preview';
        const recordRefs: RecordRef[] = dedupedKeys.map((key) => ({ EntityID: entityInfo.ID, RecordID: key }));
        const source = new ArraySource(recordRefs, entityInfo.ID, 'Array');
        const processor = new FieldRulesProcessor({ RuleSet: input.RuleSet, DryRun: isPreview });
        const tracker = buildTracker(provider);

        const runResult = await RecordSetProcessor.Instance.Process({
            Source: source,
            Processor: processor,
            Tracker: tracker,
            ContextUser: user,
            Provider: provider,
            RecordProcessID: input.TemplateRecordProcessID ?? undefined,
            EntityID: entityInfo.ID,
            TriggeredBy: 'OnDemand',
            DryRun: isPreview,
            BatchSize: resolveBatchSize(input.BatchSize),
            MaxConcurrency: 1,
            ErrorThresholdPercent: 100, // Never trip circuit breaker silently mid-selection; report exact per-record outcomes
            Configuration: { RuleSet: input.RuleSet, Mode: input.Mode },
            OnProgress: (p) => {
                context.emitProgress({
                    OperationKey: ENTITY_BULK_EXECUTE_FIELD_RULES_KEY,
                    Handle: context.handle,
                    Status: 'Running',
                    Processed: p.Processed,
                    Total: p.Total ?? dedupedKeys.length,
                    Message: isPreview
                        ? `Previewed ${p.Processed} of ${dedupedKeys.length} ${entityInfo.Name} record(s)…`
                        : `Updated ${p.Success} of ${dedupedKeys.length} ${entityInfo.Name} record(s)…`,
                    Payload: {
                        EntityName: entityInfo.Name,
                        Mode: input.Mode,
                        Success: p.Success,
                        Error: p.Error,
                        Skipped: p.Skipped,
                    },
                });
            },
        });

        const { Diffs, ChangedRecordCount, FailedRecordKeys } = mapOutcomesToDiffs(tracker.RecordedOutcomes);
        const aiEst = estimateAiUsage(input.RuleSet, dedupedKeys.length);

        let previewToken: string | undefined;
        let previewExpiresAt: string | undefined;
        if (isPreview && runResult.Error === 0) {
            const expiresMs = Date.now() + PREVIEW_TOKEN_TTL_MS;
            previewToken = signPreviewToken(user.ID, entityInfo.Name, input.RuleSet, dedupedKeys, expiresMs);
            previewExpiresAt = new Date(expiresMs).toISOString();
        }

        const success = runResult.Error === 0 && FailedRecordKeys.length === 0;
        return {
            Success: success,
            Mode: input.Mode,
            ProcessRunID: runResult.ProcessRunID || undefined,
            PreviewToken: previewToken,
            PreviewExpiresAt: previewExpiresAt,
            TotalAttempted: dedupedKeys.length,
            ChangedRecordCount: ChangedRecordCount,
            UpdatedCount: isPreview ? 0 : runResult.Success,
            SkippedCount: runResult.Skipped,
            FailedCount: runResult.Error,
            FailedRecordKeys: FailedRecordKeys,
            Diffs: Diffs,
            ValidationErrors: [],
            Warnings: [],
            ...(aiEst.Tokens !== undefined ? { EstimatedAiTokens: aiEst.Tokens } : {}),
            ...(aiEst.CostUsd !== undefined ? { EstimatedAiCostUsd: aiEst.CostUsd } : {}),
            ...(runResult.ErrorMessage ? { ErrorMessage: runResult.ErrorMessage } : {}),
        };
    }

    private failureOutput(
        mode: BulkExecuteFieldRulesInput['Mode'],
        totalAttempted: number,
        errorMessage: string,
    ): BulkExecuteFieldRulesOutput {
        return {
            Success: false,
            Mode: mode,
            TotalAttempted: totalAttempted,
            ChangedRecordCount: 0,
            UpdatedCount: 0,
            SkippedCount: 0,
            FailedCount: totalAttempted,
            FailedRecordKeys: [],
            Diffs: [],
            ValidationErrors: [],
            Warnings: [],
            ErrorMessage: errorMessage,
        };
    }
}

/** Ensures `Entity.BulkExecuteFieldRules` `@RegisterClass` decorator is evaluated on server startup. */
export function LoadEntityBulkExecuteFieldRulesOperation(): void {
    void EntityBulkExecuteFieldRulesServerOperation;
}
