/**
 * @fileoverview Server-side `BaseRemotableOperation` implementation for `Entity.BulkExecuteFieldRules`.
 *
 * Built directly on top of MemberJunction's hardened Record Set Processing engine
 * (`RecordSetProcessor` + `FieldRulesProcessor` + `GenericProcessRunTracker` + `EntityFieldRules`):
 * - Enforces active, non-scope-limited principal + `Bulk Edit:*` capability hierarchy & row caps
 * - Validates every rule shape in `Authorize()` before checking capabilities (clean `FORBIDDEN`)
 * - Validates `TemplateRecordProcessID` ownership/entity/WorkType before audit attribution
 * - Enforces entity `AllowUpdateAPI`, `EntityPermission.CanUpdate`, and full FLS (`EntityFieldRules.Validate`)
 * - Issues & verifies short-lived, anti-replay HMAC-SHA256 `PreviewToken` bound to
 *   `(userId, entityName, templateId, ruleSet, sorted recordKeys, live record state fingerprint, jti, expiresAt)`
 *   using stable multi-node key material (`mj.config.cjs` `bulkEdit.previewTokenSecret` -> HKDF over server key material)
 * - Writes an `MJ: Process Runs` audit row (`RecordProcessID = validatedTemplateId ?? NULL`, `StartedByUserID = user.ID`)
 * - Streams live RO-3 progress notifications via `context.emitProgress(...)`
 *
 * @module @memberjunction/server
 */

import { createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import {
    BaseEntity,
    BaseRemotableOperation,
    CompositeKey,
    EntityFieldRules,
    type EntityInfo,
    type IMetadataProvider,
    IsValidFieldRuleShape,
    LogError,
    type RemoteOpServerContext,
    UserInfo,
} from '@memberjunction/core';
import { MJRecordProcessEntity } from '@memberjunction/core-entities';
import {
    GetGlobalObjectStore,
    NormalizeUUID,
    RegisterClass,
    UUIDsEqual,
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
    DEFAULT_BULK_EDIT_PREVIEW_LIMIT,
    ENTITY_BULK_EXECUTE_FIELD_RULES_KEY,
    EntityBulkExecuteFieldRulesOperation,
    MAX_BULK_EDIT_PREVIEW_LIMIT,
    MAX_BULK_EDIT_RECORDS,
    MAX_REMOTE_BULK_UPDATE_RECORDS,
    MIN_BULK_EDIT_PREVIEW_LIMIT,
    type BulkExecuteFieldRulesDiffRow,
    type BulkExecuteFieldRulesInput,
    type BulkExecuteFieldRulesOutput,
} from '@memberjunction/viewing-core';
import { IsScopeLimitedPrincipal } from '../auth/scopeLimitedPrincipal.js';
import {
    PREVIEW_TOKEN_KEY_MATERIAL_STORE_KEY,
    PREVIEW_TOKEN_SECRET_STORE_KEY,
    RegisterBulkEditPreviewTokenKeyMaterial,
    type BulkEditPreviewKeyMaterialConfig,
} from './bulkEditPreviewKeyMaterial.js';

export { RegisterBulkEditPreviewTokenKeyMaterial, type BulkEditPreviewKeyMaterialConfig };

const PREVIEW_TOKEN_CONSUMED_JTI_STORE_KEY = '__MJ_BULK_EDIT_CONSUMED_PREVIEW_JTIS__';
const PREVIEW_TOKEN_WARNED_STORE_KEY = '__MJ_BULK_EDIT_PREVIEW_EPHEMERAL_WARNED__';
const PREVIEW_TOKEN_TTL_MS = 15 * 60 * 1000; // 15-minute validity window for a signed Dry-Run Preview confirmation token
const MIN_SECRET_LENGTH = 16; // Minimum character length for a configured preview token secret
const HKDF_KEY_BYTE_LENGTH = 32; // 256-bit HMAC key derived via HKDF-SHA256 for multi-node consistency
const ESTIMATED_AI_TOKENS_PER_PROMPT_ROW = 800; // Conservative per-row token estimate for pre-flight AI prompt rule budgets
const ESTIMATED_AI_USD_PER_PROMPT_ROW = 0.002; // Conservative per-row USD estimate when prompt pricing metadata is unavailable

function getPreviewTokenSecret(): Buffer {
    const store = GetGlobalObjectStore();
    const cached = store[PREVIEW_TOKEN_SECRET_STORE_KEY];
    if (Buffer.isBuffer(cached)) {
        return cached;
    }

    const registered = store[PREVIEW_TOKEN_KEY_MATERIAL_STORE_KEY] as BulkEditPreviewKeyMaterialConfig | undefined;
    const explicitSecret = (registered?.ConfiguredSecret ?? process.env['MJ_BULK_EDIT_PREVIEW_SECRET'] ?? '').trim();
    if (explicitSecret.length >= MIN_SECRET_LENGTH) {
        const derived = Buffer.from(
            hkdfSync('sha256', Buffer.from(explicitSecret, 'utf8'), 'mj-bulk-edit-preview-salt-v1', 'mj-bulk-edit-preview', HKDF_KEY_BYTE_LENGTH),
        );
        store[PREVIEW_TOKEN_SECRET_STORE_KEY] = derived;
        return derived;
    }

    const fallbackIkm = (
        registered?.FallbackKeyMaterial ??
        process.env['MJ_MAGIC_LINK_PRIVATE_KEY'] ??
        process.env['MJ_ENCRYPTION_KEY'] ??
        ''
    ).trim();
    if (fallbackIkm.length >= MIN_SECRET_LENGTH) {
        const derived = Buffer.from(
            hkdfSync('sha256', Buffer.from(fallbackIkm, 'utf8'), 'mj-bulk-edit-preview-salt-v1', 'mj-bulk-edit-preview', HKDF_KEY_BYTE_LENGTH),
        );
        store[PREVIEW_TOKEN_SECRET_STORE_KEY] = derived;
        return derived;
    }

    // Last resort: ephemeral per-process CSPRNG key with one-time operator warning
    const ephemeral = randomBytes(HKDF_KEY_BYTE_LENGTH);
    store[PREVIEW_TOKEN_SECRET_STORE_KEY] = ephemeral;
    if (!store[PREVIEW_TOKEN_WARNED_STORE_KEY]) {
        store[PREVIEW_TOKEN_WARNED_STORE_KEY] = true;
        LogError(
            '[BulkEdit] bulkEdit.previewTokenSecret is not configured and no fallback server key material is present. ' +
            'Using an ephemeral per-process secret; dry-run preview tokens will fail across multi-node or restarted MJAPI instances.',
        );
    }
    return ephemeral;
}

function getConsumedJtiMap(): Map<string, number> {
    const store = GetGlobalObjectStore();
    if (!(store[PREVIEW_TOKEN_CONSUMED_JTI_STORE_KEY] instanceof Map)) {
        store[PREVIEW_TOKEN_CONSUMED_JTI_STORE_KEY] = new Map<string, number>();
    }
    return store[PREVIEW_TOKEN_CONSUMED_JTI_STORE_KEY] as Map<string, number>;
}

function consumePreviewJti(jti: string, expiresAtMs: number): boolean {
    const now = Date.now();
    const consumed = getConsumedJtiMap();
    for (const [key, exp] of consumed.entries()) {
        if (exp <= now) consumed.delete(key);
    }
    if (consumed.has(jti)) {
        return false;
    }
    consumed.set(jti, expiresAtMs);
    return true;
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

interface PreviewTokenBinding {
    UserId: string;
    EntityName: string;
    TemplateId: string;
    RuleSet: FieldRuleSet;
    RecordKeys: readonly string[];
    StateHash: string;
}

function buildPreviewTokenPayload(binding: PreviewTokenBinding, jti: string, expiresAtMs: number): string {
    const sortedKeys = [...binding.RecordKeys].sort();
    return [
        NormalizeUUID(binding.UserId),
        binding.EntityName.trim().toLowerCase(),
        binding.TemplateId ? NormalizeUUID(binding.TemplateId) : '',
        canonicalSha256(binding.RuleSet),
        canonicalSha256(sortedKeys),
        binding.StateHash,
        jti,
        String(expiresAtMs),
    ].join('|');
}

function signPreviewToken(binding: PreviewTokenBinding, expiresAtMs: number): string {
    const jti = randomBytes(12).toString('hex');
    const payload = buildPreviewTokenPayload(binding, jti, expiresAtMs);
    const sig = createHmac('sha256', getPreviewTokenSecret()).update(payload, 'utf8').digest('hex');
    return `${expiresAtMs}.${jti}.${sig}`;
}

function verifyAndConsumePreviewToken(token: string | undefined, binding: PreviewTokenBinding): boolean {
    if (!token || typeof token !== 'string') return false;
    const parts = token.split('.');
    if (parts.length !== 3) return false;
    const [expRaw, jti, providedHex] = parts;
    const expiresAtMs = Number(expRaw);
    if (!Number.isFinite(expiresAtMs) || expiresAtMs < Date.now() || !jti || !providedHex) return false;

    const payload = buildPreviewTokenPayload(binding, jti, expiresAtMs);
    const expectedHex = createHmac('sha256', getPreviewTokenSecret()).update(payload, 'utf8').digest('hex');
    const a = Buffer.from(providedHex, 'utf8');
    const b = Buffer.from(expectedHex, 'utf8');
    if (a.length !== b.length || !timingSafeEqual(a, b)) return false;

    return consumePreviewJti(jti, expiresAtMs);
}

/**
 * Computes a deterministic SHA-256 fingerprint of the target records' current state
 * (`key + __mj_UpdatedAt + target field values`). Because any mutation updates `__mj_UpdatedAt`
 * and/or the target field values, this invalidates a PreviewToken across all load-balanced nodes
 * after the first apply or after any concurrent edit, with zero shared state required.
 */
/** Resolves an FLS-safe human display name from a loaded entity record (supports multi-field IsNameField such as FirstName + LastName). */
function resolveEntityDisplayName(
    obj: BaseEntity,
    allFields: Readonly<Record<string, unknown>>,
    entityInfo: EntityInfo,
    user: UserInfo,
): string | undefined {
    const denied = typeof entityInfo.GetEffectiveDeniedReadFields === 'function'
        ? entityInfo.GetEffectiveDeniedReadFields(user)
        : new Set<string>();
    const readSafe = (fieldName: string): string | null => {
        if (denied.has(fieldName.toLowerCase())) return null;
        if (typeof obj.IsFieldReadableByActiveUser === 'function' && !obj.IsFieldReadableByActiveUser(fieldName)) {
            return null;
        }
        const raw = allFields[fieldName];
        if (raw === null || raw === undefined) return null;
        const text = String(raw).trim();
        return text.length > 0 ? text : null;
    };

    const nameFields = (entityInfo.Fields ?? [])
        .filter((f) => f.IsNameField)
        .sort((a, b) => (a.Sequence ?? Number.MAX_SAFE_INTEGER) - (b.Sequence ?? Number.MAX_SAFE_INTEGER));
    const hasLiteralName = nameFields.some((f) => f.Name.trim().toLowerCase() === 'name');
    if (nameFields.length > 1 && !hasLiteralName) {
        const parts = nameFields.map((f) => readSafe(f.Name)).filter((v): v is string => Boolean(v));
        if (parts.length > 0) return parts.join(' ');
    }

    if (typeof obj.GetRecordName === 'function') {
        const recName = obj.GetRecordName();
        if (recName !== null && recName !== undefined) {
            const trimmed = String(recName).trim();
            if (trimmed.length > 0) return trimmed;
        }
    }
    if (entityInfo.NameField) {
        const val = readSafe(entityInfo.NameField.Name);
        if (val) return val;
    }

    const firstField = (entityInfo.Fields ?? []).find((f) => f.Name.toLowerCase() === 'firstname');
    const lastField = (entityInfo.Fields ?? []).find((f) => f.Name.toLowerCase() === 'lastname');
    if (firstField || lastField) {
        const parts = [firstField ? readSafe(firstField.Name) : null, lastField ? readSafe(lastField.Name) : null]
            .filter((v): v is string => Boolean(v));
        if (parts.length > 0) return parts.join(' ');
    }
    return undefined;
}

async function computeLiveRecordsStateHash(
    entityInfo: EntityInfo,
    recordKeys: readonly string[],
    ruleSet: FieldRuleSet,
    provider: IMetadataProvider,
    user: UserInfo,
): Promise<{ StateHash: string; DisplayNames: Map<string, string> }> {
    const targetFields = Array.from(new Set(ruleSet.Rules.map((r) => r.TargetField))).sort();
    const sortedKeys = [...recordKeys].sort();
    const snapshots: Array<Record<string, unknown>> = [];
    const displayNames = new Map<string, string>();

    for (const rawKey of sortedKeys) {
        const obj = await provider.GetEntityObject<BaseEntity>(entityInfo.Name, user);
        const loaded = await obj.InnerLoad(CompositeKey.FromURLSegment(entityInfo, rawKey));
        if (!loaded) {
            snapshots.push({ Key: rawKey, Loaded: false });
            continue;
        }
        // fls-guard: hashed server-side into SHA-256 state fingerprint and FLS-filtered name extraction only
        const all = obj.GetAll();
        const displayName = resolveEntityDisplayName(obj, all, entityInfo, user);
        if (displayName) {
            displayNames.set(rawKey, displayName);
        }
        const updatedAt = all['__mj_UpdatedAt'];
        const targetValues: Record<string, unknown> = {};
        for (const f of targetFields) {
            targetValues[f] = all[f] ?? null;
        }
        snapshots.push({
            Key: rawKey,
            Loaded: true,
            UpdatedAt: updatedAt instanceof Date ? updatedAt.toISOString() : (updatedAt ?? null),
            TargetValues: targetValues,
        });
    }

    return { StateHash: canonicalSha256(snapshots), DisplayNames: displayNames };
}

function resolvePreviewLimit(requested?: number): number {
    if (typeof requested !== 'number' || !Number.isFinite(requested)) {
        return DEFAULT_BULK_EDIT_PREVIEW_LIMIT;
    }
    return Math.min(
        MAX_BULK_EDIT_PREVIEW_LIMIT,
        Math.max(MIN_BULK_EDIT_PREVIEW_LIMIT, Math.floor(requested)),
    );
}

function resolveBatchSize(requested?: number): number {
    if (typeof requested !== 'number' || !Number.isFinite(requested) || requested <= 0) {
        return MAX_BULK_EDIT_RECORDS;
    }
    return Math.min(MAX_BULK_EDIT_RECORDS, Math.max(1, Math.floor(requested)));
}

function collectNonDeterministicPreviewWarnings(ruleSet: FieldRuleSet): string[] {
    const hasNonDeterministic = ruleSet.Rules.some((r) => {
        if (r.Source.Kind === 'prompt' || r.Source.Kind === 'lookup' || r.Source.Kind === 'entityDocument') {
            return true;
        }
        if (r.Source.Kind === 'formula') {
            return /(?:TODAY|NOW)\s*\(/i.test(r.Source.Expression);
        }
        return false;
    });
    return hasNonDeterministic
        ? ['Values from AI, lookup, or time-based rules are recomputed at apply time and may differ from this preview.']
        : [];
}

function estimateAiUsage(ruleSet: FieldRuleSet, recordCount: number): { Tokens?: number; CostUsd?: number } {
    const promptRules = ruleSet.Rules.filter((r) => r.Source.Kind === 'prompt').length;
    if (promptRules === 0) return {};
    return {
        Tokens: promptRules * recordCount * ESTIMATED_AI_TOKENS_PER_PROMPT_ROW,
        CostUsd: Number((promptRules * recordCount * ESTIMATED_AI_USD_PER_PROMPT_ROW).toFixed(4)),
    };
}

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
    displayNamesByKey: ReadonlyMap<string, string>,
): { Diffs: BulkExecuteFieldRulesDiffRow[]; ChangedRecordCount: number; FailedRecordKeys: string[] } {
    const diffs: BulkExecuteFieldRulesDiffRow[] = [];
    const failedKeys: string[] = [];
    let changedRecords = 0;

    for (const { Record: rec, Result: res } of outcomes) {
        const payload = res.ResultPayload as FieldRulesResultPayload | undefined;
        const resolvedDisplayName =
            payload?.RecordDisplayName?.trim() ||
            displayNamesByKey.get(rec.RecordID) ||
            rec.RecordID;

        if (res.Status === 'Failed') {
            failedKeys.push(rec.RecordID);
        }
        const changes: readonly FieldChange[] = payload?.Changes ?? [];
        if (changes.length === 0) {
            if (res.Status === 'Failed') {
                diffs.push({
                    RecordKey: rec.RecordID,
                    RecordDisplayName: resolvedDisplayName,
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
                RecordDisplayName: resolvedDisplayName,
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
        // F-9: verify every rule has a valid structural shape so malformed rules return FORBIDDEN cleanly
        if (!input.RuleSet.Rules.every((r) => IsValidFieldRuleShape(r))) return false;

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

        // F-3: validate TemplateRecordProcessID before audit attribution or token binding
        const templateValidation = await this.validateTemplateAttribution(
            input.TemplateRecordProcessID,
            entityInfo,
            provider,
            user,
        );
        if (templateValidation.Valid === false) {
            return this.failureOutput(input.Mode, dedupedKeys.length, templateValidation.ErrorMessage);
        }
        const validatedTemplateId = templateValidation.TemplateId;

        const validation = EntityFieldRules.Validate(entityInfo.Name, input.RuleSet, provider, user);
        if (!validation.Valid) {
            return {
                ...this.failureOutput(input.Mode, dedupedKeys.length, validation.Errors[0] ?? 'Field rules validation failed.'),
                ValidationErrors: validation.Errors,
            };
        }

        const capabilities = BulkEditAuthPolicy.ResolveCapabilities(entityInfo, user, provider);
        const requiresPreview = BulkEditAuthPolicy.RequiresDryRunPreview(dedupedKeys.length, input.RuleSet, capabilities);

        // Compute live record state hash only when previewing or verifying a required preview token (F-2 + F-4)
        const needsStateHash = input.Mode === 'preview' || (input.Mode === 'apply' && requiresPreview);
        const stateSnapshot = needsStateHash
            ? await computeLiveRecordsStateHash(entityInfo, dedupedKeys, input.RuleSet, provider, user)
            : { StateHash: '', DisplayNames: new Map<string, string>() };
        const tokenBinding: PreviewTokenBinding = {
            UserId: user.ID,
            EntityName: entityInfo.Name,
            TemplateId: validatedTemplateId ?? '',
            RuleSet: input.RuleSet,
            RecordKeys: dedupedKeys,
            StateHash: stateSnapshot.StateHash,
        };

        if (input.Mode === 'apply' && requiresPreview) {
            const tokenValid = verifyAndConsumePreviewToken(input.PreviewToken, tokenBinding);
            if (!tokenValid) {
                return this.failureOutput(
                    'apply',
                    dedupedKeys.length,
                    'A fresh, unconsumed Dry-Run Preview confirmation token matching the current record state is required before applying these rules.',
                );
            }
        }

        return this.executeWithRecordSetProcessor(
            entityInfo,
            dedupedKeys,
            input,
            validatedTemplateId,
            tokenBinding,
            stateSnapshot.DisplayNames,
            provider,
            user,
            context,
        );
    }

    private async validateTemplateAttribution(
        rawTemplateId: string | undefined,
        entityInfo: EntityInfo,
        provider: IMetadataProvider,
        user: UserInfo,
    ): Promise<{ Valid: true; TemplateId?: string } | { Valid: false; ErrorMessage: string }> {
        const trimmed = typeof rawTemplateId === 'string' ? rawTemplateId.trim() : '';
        if (!trimmed) {
            return { Valid: true, TemplateId: undefined };
        }
        const rp = await provider.GetEntityObject<MJRecordProcessEntity>('MJ: Record Processes', user);
        const loaded = await rp.Load(trimmed);
        if (!loaded) {
            return { Valid: false, ErrorMessage: `Template Record Process "${trimmed}" was not found or is not accessible.` };
        }
        if (rp.WorkType !== 'FieldRules') {
            return { Valid: false, ErrorMessage: `Record Process "${trimmed}" is not a FieldRules template.` };
        }
        if (!rp.EntityID || !UUIDsEqual(rp.EntityID, entityInfo.ID)) {
            return { Valid: false, ErrorMessage: `Template Record Process "${trimmed}" does not target entity "${entityInfo.Name}".` };
        }
        return { Valid: true, TemplateId: rp.ID || trimmed };
    }

    private async executeWithRecordSetProcessor(
        entityInfo: EntityInfo,
        dedupedKeys: readonly string[],
        input: BulkExecuteFieldRulesInput,
        validatedTemplateId: string | undefined,
        tokenBinding: PreviewTokenBinding,
        displayNamesByKey: ReadonlyMap<string, string>,
        provider: IMetadataProvider,
        user: UserInfo,
        context: RemoteOpServerContext,
    ): Promise<BulkExecuteFieldRulesOutput> {
        const isPreview = input.Mode === 'preview';
        const effectivePreviewLimit = isPreview ? resolvePreviewLimit(input.PreviewLimit) : dedupedKeys.length;
        const keysToProcess = isPreview ? dedupedKeys.slice(0, effectivePreviewLimit) : dedupedKeys;
        const previewSampled = isPreview && keysToProcess.length < dedupedKeys.length;
        const recordRefs: RecordRef[] = keysToProcess.map((key) => ({ EntityID: entityInfo.ID, RecordID: key }));
        const source = new ArraySource(recordRefs, entityInfo.ID, 'Array');
        const processor = new FieldRulesProcessor({ RuleSet: input.RuleSet, DryRun: isPreview });
        const tracker = buildTracker(provider);

        const runResult = await RecordSetProcessor.Instance.Process({
            Source: source,
            Processor: processor,
            Tracker: tracker,
            ContextUser: user,
            Provider: provider,
            RecordProcessID: validatedTemplateId,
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
                    Total: p.Total ?? keysToProcess.length,
                    Message: isPreview
                        ? `Previewed ${p.Processed} of ${keysToProcess.length} ${entityInfo.Name} record(s)…`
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

        const { Diffs, ChangedRecordCount, FailedRecordKeys } = mapOutcomesToDiffs(
            tracker.RecordedOutcomes,
            displayNamesByKey,
        );
        const aiEst = estimateAiUsage(input.RuleSet, dedupedKeys.length);

        let previewToken: string | undefined;
        let previewExpiresAt: string | undefined;
        if (isPreview && runResult.Error === 0) {
            const expiresMs = Date.now() + PREVIEW_TOKEN_TTL_MS;
            previewToken = signPreviewToken(tokenBinding, expiresMs);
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
            ...(isPreview
                ? {
                      PreviewSampled: previewSampled,
                      PreviewedRecordCount: keysToProcess.length,
                  }
                : {}),
            ChangedRecordCount: ChangedRecordCount,
            UpdatedCount: isPreview ? 0 : runResult.Success,
            SkippedCount: runResult.Skipped,
            FailedCount: runResult.Error,
            FailedRecordKeys: FailedRecordKeys,
            Diffs: Diffs,
            ValidationErrors: [],
            Warnings: isPreview ? collectNonDeterministicPreviewWarnings(input.RuleSet) : [],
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
