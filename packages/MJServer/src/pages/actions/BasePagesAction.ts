/**
 * @fileoverview Shared base for the MJ Pages Core Actions: typed parameter extraction, JSON
 * parameter parsing, output binding, provider resolution (never the global provider), spec
 * validation reporting, and uniform error results.
 * @module @memberjunction/server/pages
 */
import { BaseAction } from '@memberjunction/actions';
import type { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import type { IMetadataProvider } from '@memberjunction/core';
import { LogError, RunInEntityTransaction } from '@memberjunction/core';
import { NormalizeUUID } from '@memberjunction/global';
import { ParsePageJson, type PageJsonValue, type PageSpecDiagnostic } from '@memberjunction/public-pages-core';
import { CreateIsolatedProvider } from '../../isolatedProvider.js';
import type { PagesDataProvider } from '../pagesData.js';

/** Raw action parameter values (the `ActionParam.Value` shapes callers actually send). */
export type PagesActionParamValue = string | number | boolean | Date | null | undefined | PagesActionParamObject | PagesActionParamValue[];
/** Object-shaped action parameter value. */
export interface PagesActionParamObject {
    [key: string]: PagesActionParamValue;
}

/** Outcome of reading an optional typed parameter. */
export type PagesParamResult<T> = { Provided: false } | { Provided: true; Ok: true; Value: T } | { Provided: true; Ok: false; Error: string };

/** Outcome of reading a parameter that falls back to a default. */
export type PagesDefaultedParamResult<T> = { Ok: true; Value: T } | { Ok: false; Error: string };

/** Abstract base for `Pages:` actions. */
export abstract class BasePagesAction extends BaseAction {
    /** Raw parameter value (case-insensitive name match), or undefined. */
    protected GetRawParam(params: RunActionParams, name: string): PagesActionParamValue {
        const target = name.trim().toLowerCase();
        const value: PagesActionParamValue = params.Params.find((p) => p.Name.trim().toLowerCase() === target)?.Value;
        return value;
    }

    /** Trimmed non-empty string parameter, or undefined. */
    protected GetStringParam(params: RunActionParams, name: string): string | undefined {
        const value = this.GetRawParam(params, name);
        if (value === undefined || value === null || typeof value === 'object') {
            return undefined;
        }
        const trimmed = String(value).trim();
        return trimmed.length > 0 ? trimmed : undefined;
    }

    /** Boolean parameter (`true/false/1/0/yes/no`), defaulting when absent. */
    protected GetBooleanParam(params: RunActionParams, name: string, defaultValue: boolean): PagesDefaultedParamResult<boolean> {
        const value = this.GetRawParam(params, name);
        if (value === undefined || value === null || value === '') {
            return { Ok: true, Value: defaultValue };
        }
        if (typeof value === 'boolean') return { Ok: true, Value: value };
        const text = String(value).trim().toLowerCase();
        if (['true', '1', 'yes'].includes(text)) return { Ok: true, Value: true };
        if (['false', '0', 'no'].includes(text)) return { Ok: true, Value: false };
        return { Ok: false, Error: `Parameter '${name}' must be true or false.` };
    }

    /** JSON parameter (object/array value or JSON text) as a {@link PageJsonValue}. */
    protected GetJsonParam(params: RunActionParams, name: string): PagesParamResult<PageJsonValue> {
        const value = this.GetRawParam(params, name);
        if (value === undefined || value === null || value === '') {
            return { Provided: false };
        }
        const text = typeof value === 'string' ? value : JSON.stringify(value);
        const parsed = ParsePageJson(text);
        if (!parsed.Ok) {
            if (typeof value === 'string' && !/^\s*[[{"]/.test(value)) {
                return { Provided: true, Ok: true, Value: value };
            }
            return { Provided: true, Ok: false, Error: `Parameter '${name}' is not valid JSON: ${'Error' in parsed ? parsed.Error : 'unknown error'}` };
        }
        return { Provided: true, Ok: true, Value: parsed.Value };
    }

    /** Date parameter (ISO text or Date), or an error. */
    protected GetDateParam(params: RunActionParams, name: string): PagesParamResult<Date> {
        const value = this.GetRawParam(params, name);
        if (value === undefined || value === null || value === '') {
            return { Provided: false };
        }
        const date = value instanceof Date ? value : new Date(String(value));
        return Number.isNaN(date.getTime()) ? { Provided: true, Ok: false, Error: `Parameter '${name}' must be an ISO-8601 date.` } : { Provided: true, Ok: true, Value: date };
    }

    /** Value-list parameter constrained to the entity union. */
    protected GetChoiceParam<T extends string>(params: RunActionParams, name: string, allowed: readonly T[], fallback: T): PagesDefaultedParamResult<T> {
        const raw = this.GetStringParam(params, name);
        if (raw === undefined) {
            return { Ok: true, Value: fallback };
        }
        const match = allowed.find((candidate) => candidate.toLowerCase() === raw.toLowerCase());
        return match ? { Ok: true, Value: match } : { Ok: false, Error: `Invalid value '${raw}' for '${name}'. Allowed: ${allowed.join(', ')}.` };
    }

    /** The error message of a failed parameter read, or null when it succeeded (or was not provided). */
    protected ParamError<T>(result: PagesParamResult<T> | PagesDefaultedParamResult<T>): string | null {
        return 'Error' in result ? result.Error : null;
    }

    /** Appends an output parameter. */
    protected AddOutput(params: RunActionParams, name: string, value: PagesActionParamValue): void {
        params.Params.push({ Name: name, Type: 'Output', Value: value });
    }

    /**
     * The provider to run on: the caller's provider when it can run views (per-request providers
     * from resolvers/agents), otherwise a fresh isolated provider — never the shared global one.
     */
    protected async ResolveProvider(params: RunActionParams): Promise<PagesDataProvider> {
        const supplied: IMetadataProvider | undefined = params.Provider;
        if (supplied && IsPagesDataProvider(supplied)) {
            return supplied;
        }
        return CreateIsolatedProvider();
    }

    protected Fail(code: string, message: string): ActionResultSimple {
        return { Success: false, ResultCode: code, Message: message };
    }

    protected MissingParameter(name: string): ActionResultSimple {
        return this.Fail('MISSING_PARAMETER', `Required parameter '${name}' was not provided.`);
    }

    protected InvalidParameter(message: string): ActionResultSimple {
        return this.Fail('INVALID_PARAMETER', message);
    }

    /** A `VALIDATION_FAILED` result listing spec errors (also output as `Diagnostics`). */
    protected SpecValidationFailed(params: RunActionParams, errors: PageSpecDiagnostic[]): ActionResultSimple {
        this.AddOutput(params, 'Diagnostics', errors.map((e) => ({ Severity: e.Severity, Code: e.Code, Path: e.Path, Message: e.Message })));
        return this.Fail('VALIDATION_FAILED', `Page spec is invalid: ${errors.map((e) => `${e.Path}: ${e.Message}`).join('; ')}`);
    }

    protected Succeed(message: string): ActionResultSimple {
        return { Success: true, ResultCode: 'SUCCESS', Message: message };
    }

    protected HandleError(actionName: string, error: Error | string | object | null | undefined): ActionResultSimple {
        if (error instanceof PagesActionError) {
            LogError(`[${actionName}] ${error.Code}: ${error.message}`);
            return this.Fail(error.Code, error.message);
        }
        const message = error instanceof Error ? error.message : String(error);
        LogError(`[${actionName}] ${message}`);
        return this.Fail('FAILED', message);
    }

    /** Throws when ContextUser is missing (server actions never fall back to a system principal). */
    protected RequireContextUser(params: RunActionParams): void {
        if (!params.ContextUser) {
            throw new Error('ContextUser is required to run Pages actions.');
        }
    }
}

/** True when a provider can run views as well as build entity objects. */
export function IsPagesDataProvider(provider: IMetadataProvider): provider is PagesDataProvider {
    return typeof Reflect.get(provider, 'RunView') === 'function';
}

/** Saves an entity or throws with `LatestResult.CompleteMessage` (rolls back the enclosing transaction). */
export async function SaveOrThrow(entity: { Save(): Promise<boolean>; LatestResult?: { CompleteMessage?: string } | null }, entityName: string): Promise<void> {
    if (!(await entity.Save())) {
        throw new Error(`Saving ${entityName} failed: ${entity.LatestResult?.CompleteMessage ?? 'unknown error'}`);
    }
}

/** A typed, expected action failure: `HandleError` turns it into `{ Success: false, ResultCode: Code }`. */
export class PagesActionError extends Error {
    constructor(
        public readonly Code: string,
        message: string,
    ) {
        super(message);
        this.name = 'PagesActionError';
    }
}

/** The persistence surface the compensating write log needs from an entity. */
export interface CompensableEntity {
    Save(): Promise<boolean>;
    Delete?(): Promise<boolean>;
    LatestResult?: { CompleteMessage?: string } | null;
}

/** One undo step recorded after a successful write. */
interface CompensationStep {
    Label: string;
    Undo(): Promise<void>;
}

/**
 * Thrown by a {@link SaveTrackedOptions.BeforeUndo} guard to refuse an undo step whose
 * prerequisite undo did not take effect (for example demoting a version the page still points
 * at). The step is skipped — never half-applied — and the rollback reports reconciliation.
 */
export class CompensationBlockedError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'CompensationBlockedError';
    }
}

/**
 * What a {@link SaveTrackedOptions.BeforeUndo} guard decided: `'Run'` (or no value) restores the
 * snapshot; `'Skip'` leaves the write in place as a deliberate no-op — not a failure — because the
 * persisted state shows the undo is no longer this operation's to make (for example a concurrent
 * publisher now owns the page pointer).
 */
export type BeforeUndoDecision = 'Run' | 'Skip';

/** Options for {@link CompensatingWriteLog.SaveTracked}. */
export interface SaveTrackedOptions {
    /**
     * Runs right before the undo step restores this entity. Throw {@link CompensationBlockedError}
     * to keep the entity as written because a dependent record (already undone, or whose undo
     * failed) still relies on it; return `'Skip'` to leave it as written without reporting a failure.
     */
    BeforeUndo?: () => Promise<BeforeUndoDecision | void>;
}

/** One undo step that could not be applied during {@link CompensatingWriteLog.Rollback}. */
export interface CompensationFailure {
    Label: string;
    Message: string;
    /** True when a {@link SaveTrackedOptions.BeforeUndo} guard deliberately kept the write (manual reconciliation required). */
    Blocked: boolean;
}

/** `ResultCode` for a failed multi-record write whose rollback was deliberately stopped to keep the live state consistent. */
export const ROLLBACK_RECONCILIATION_REQUIRED = 'ROLLBACK_RECONCILIATION_REQUIRED';

/**
 * Records every successful write of a multi-record operation so it can be undone when a later
 * write fails and the provider cannot roll back for us (`SupportsEntityTransactions !== true`).
 *
 * - {@link SaveTracked} snapshots the named fields, applies the mutation, and saves. A failed save
 *   restores the in-memory snapshot (nothing reached the database) and throws; a successful save
 *   registers an undo step that restores the snapshot and re-saves. An optional `BeforeUndo` guard
 *   makes the undo dependency-aware: it can refuse the restore when a later undo did not land.
 * - {@link CreateTracked} saves a new record and registers an undo step that deletes it.
 * - {@link Rollback} runs the undo steps newest-first and reports any step that failed or was blocked.
 */
export class CompensatingWriteLog {
    private readonly steps: CompensationStep[] = [];

    /** Snapshot `fields`, run `mutate`, save; on success register a restore-and-resave undo step. */
    public async SaveTracked<T extends CompensableEntity, K extends keyof T>(entity: T, entityName: string, fields: readonly K[], mutate: () => void, options: SaveTrackedOptions = {}): Promise<void> {
        const snapshot = fields.map((field) => ({ Field: field, Value: entity[field] }));
        const restore = (): void => {
            for (const item of snapshot) entity[item.Field] = item.Value;
        };
        mutate();
        try {
            await SaveOrThrow(entity, entityName);
        } catch (error) {
            restore();
            throw error;
        }
        this.steps.push({
            Label: `restore ${entityName}`,
            Undo: async () => {
                if (options.BeforeUndo && (await options.BeforeUndo()) === 'Skip') return;
                restore();
                await SaveOrThrow(entity, entityName);
            },
        });
    }

    /** Save a new record; on success register a delete undo step. */
    public async CreateTracked<T extends CompensableEntity>(entity: T, entityName: string): Promise<void> {
        await SaveOrThrow(entity, entityName);
        this.steps.push({
            Label: `delete new ${entityName}`,
            Undo: async () => {
                if (!entity.Delete || !(await entity.Delete())) {
                    throw new Error(`Deleting ${entityName} failed: ${entity.LatestResult?.CompleteMessage ?? 'delete not supported'}`);
                }
            },
        });
    }

    /** Undo every recorded write, newest first. Returns the steps that failed or were blocked (empty = clean). */
    public async Rollback(): Promise<CompensationFailure[]> {
        const failures: CompensationFailure[] = [];
        for (const step of [...this.steps].reverse()) {
            try {
                await step.Undo();
            } catch (error) {
                failures.push({ Label: step.Label, Message: error instanceof Error ? error.message : String(error), Blocked: error instanceof CompensationBlockedError });
            }
        }
        this.steps.length = 0;
        return failures;
    }
}

/** Outcome of {@link RunCompensatedWrites}. */
export interface CompensatedWriteResult<T> {
    Value: T;
    /** True when the provider ran the work inside a real entity transaction. */
    UsedTransaction: boolean;
}

/**
 * Runs a multi-record write atomically: inside `RunInEntityTransaction` when the provider supports
 * entity transactions, otherwise with a {@link CompensatingWriteLog} whose undo steps run when the
 * work throws. The original error is rethrown (annotated when compensation itself was incomplete).
 * When a `BeforeUndo` guard blocked an undo step, a {@link PagesActionError} with
 * {@link ROLLBACK_RECONCILIATION_REQUIRED} leads with the guard's reconciliation message.
 */
export async function RunCompensatedWrites<T>(provider: PagesDataProvider, work: (log: CompensatingWriteLog) => Promise<T>): Promise<CompensatedWriteResult<T>> {
    const log = new CompensatingWriteLog();
    if (provider.SupportsEntityTransactions === true && typeof provider.BeginEntityTransaction === 'function') {
        return { Value: await RunInEntityTransaction(provider, () => work(log)), UsedTransaction: true };
    }
    try {
        return { Value: await work(log), UsedTransaction: false };
    } catch (error) {
        const failures = await log.Rollback();
        if (failures.length === 0) {
            throw error;
        }
        const message = error instanceof Error ? error.message : String(error);
        const details = failures.map((f) => `${f.Label}: ${f.Message}`).join('; ');
        LogError(`[Pages] Compensating rollback incomplete after '${message}': ${details}`);
        const blocked = failures.filter((f) => f.Blocked);
        if (blocked.length > 0) {
            const unblocked = failures.filter((f) => !f.Blocked).map((f) => `${f.Label}: ${f.Message}`);
            const tail = unblocked.length > 0 ? ` Rollback failures: ${unblocked.join('; ')}.` : '';
            throw new PagesActionError(ROLLBACK_RECONCILIATION_REQUIRED, `${blocked.map((f) => f.Message).join(' ')} Original failure: ${message}.${tail}`);
        }
        const wrapped = new Error(`${message} (rollback incomplete: ${details})`);
        throw error instanceof PagesActionError ? new PagesActionError(error.Code, wrapped.message) : wrapped;
    }
}

/**
 * Process-wide registry of in-flight page publications, keyed by `NormalizeUUID(pageID)`; each value
 * is the tail promise of that page's queue and resolves when the newest holder releases it.
 *
 * SHARED CONTRACT: the `Symbol.for` key below is the cross-package contract with
 * `@memberjunction/ng-pages`' `WithPagePublishLock`, which keeps an identical copy of this accessor
 * (packages may not import each other). Because `Symbol.for` resolves to the same symbol in every
 * module instance, the server action, the direct publisher, and duplicate bundles of either all
 * queue on ONE map. Keep the key string and the tail-promise semantics identical in both copies.
 */
const PUBLISH_LOCK_REGISTRY_KEY: unique symbol = Symbol.for('@memberjunction/pages/publishLockByPageId');

/** `globalThis` carrying the shared publish-lock registry. */
type PublishLockHost = typeof globalThis & { [PUBLISH_LOCK_REGISTRY_KEY]?: Map<string, Promise<void>> };

/** The shared registry, created on first use. */
function publishLockRegistry(): Map<string, Promise<void>> {
    const host: PublishLockHost = globalThis;
    let registry = host[PUBLISH_LOCK_REGISTRY_KEY];
    if (!registry) {
        registry = new Map<string, Promise<void>>();
        host[PUBLISH_LOCK_REGISTRY_KEY] = registry;
    }
    return registry;
}

/**
 * Serializes `work` against every other publication of the same page in this process — including
 * `@memberjunction/ng-pages`' direct publisher, which queues on the same shared registry (keys
 * compare case-insensitively via `NormalizeUUID`). Waiters run FIFO; a rejected `work` releases the
 * lock like a resolved one. Cross-process safety still comes from the re-validation and
 * persistence-boundary checks each caller performs while writing.
 */
export async function RunWithPageLock<T>(pageID: string, work: () => Promise<T>): Promise<T> {
    const registry = publishLockRegistry();
    const key = NormalizeUUID(pageID);
    const previous = registry.get(key) ?? Promise.resolve();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
        release = resolve;
    });
    const tail = previous.then(() => held);
    registry.set(key, tail);
    try {
        await previous;
        return await work();
    } finally {
        release();
        if (registry.get(key) === tail) registry.delete(key);
    }
}
