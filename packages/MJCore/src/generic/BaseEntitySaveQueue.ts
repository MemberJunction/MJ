/**
 * @fileoverview Entity-aware façade over {@link KeyedSerialTaskQueue} for the fire-and-forget save
 * pattern. Captures the `Save()` calls, `IgnoreDirtyState` force-persist, and error extraction that
 * the agent-step / action-log / prompt-run logging sites otherwise hand-roll. The key correctness
 * property is structural: `Update`'s mutation runs *inside* the post-INSERT task, so it can never be
 * reverted by the INSERT's `finalizeSave` reload (the "stuck at Running" race becomes impossible).
 * @module @memberjunction/core
 */

import { KeyedSerialTaskQueue, SerialTaskFlushResult } from '@memberjunction/global';
import { BaseEntity } from './baseEntity';
import type { EntitySaveReturnMode } from './entityConfiguration';
import { EntitySaveOptions } from './interfaces';
import { LogError } from './logging';

/**
 * A per-entity-instance serial save queue. INSERT and UPDATE of the same `BaseEntity` instance are
 * serialized (the UPDATE waits for the INSERT to land); different entities save concurrently. All
 * saves are fire-and-forget and **never throw outward** — a failed `Save()` (returned `false` or a
 * thrown error) is logged and counted; call {@link Flush} at a run/goal boundary to await them and
 * surface the failure count.
 */
export class BaseEntitySaveQueue {
    private readonly queue = new KeyedSerialTaskQueue();
    private readonly onError?: (message: string) => void;
    private readonly saveReturnMode?: EntitySaveReturnMode;
    private readonly detachFromTransaction: boolean;

    /**
     * @param opts.onError Optional handler for a failed save's diagnostic message. Defaults to the
     *   global `LogError`. Consumers with structured logging (e.g. a category/metadata logger) pass
     *   their own so failures stay in their log stream.
     * @param opts.saveReturnMode Optional {@link EntitySaveReturnMode} forwarded to every queued
     *   `entity.Save(options)` call (e.g. `'datestamps_only'` for high-write execution log queues
     *   whose wide JSON/text payload columns are already in memory).
     * @param opts.detachFromTransaction When true, each save runs outside the enqueuer's transaction
     *   (see `IEntityDataProvider.RunOutsideAmbientTransaction`) and commits on its own. Default false:
     *   a save queued by a transaction member joins that transaction. Turn it on only for a queue that
     *   nobody awaits before the transaction commits AND whose rows reference only committed rows. A
     *   queue its owner `Flush()`es inside the transaction, with a foreign key to a row that transaction
     *   wrote, must stay attached: detached, its INSERT waits on the transaction's lock while the owner
     *   waits on the INSERT.
     */
    constructor(opts?: { onError?: (message: string) => void; saveReturnMode?: EntitySaveReturnMode; detachFromTransaction?: boolean }) {
        this.onError = opts?.onError;
        this.saveReturnMode = opts?.saveReturnMode;
        this.detachFromTransaction = opts?.detachFromTransaction === true;
    }

    /**
     * Fire-and-forget INSERT of a freshly `NewRecord()`'d entity. The entity instance is the
     * serialization key, so a subsequent {@link Update} of the same instance waits for this to land.
     */
    public Insert(entity: BaseEntity): void {
        const label = this.labelFor('Insert', entity);
        const options = this.buildSaveOptions(false);
        void this.queue.enqueue(entity, () => this.runSave(entity, label, options), { isOk: (ok) => ok === true, label });
    }

    /**
     * Fire-and-forget INSERT that waits for `dependency`'s pending tasks to settle first. Use this for
     * self-referencing foreign keys: a child entity whose FK points at `dependency` must not INSERT
     * until the dependency's own INSERT has landed in the database.
     */
    public InsertAfter(entity: BaseEntity, dependency: BaseEntity): void {
        const label = this.labelFor('Insert', entity);
        const options = this.buildSaveOptions(false);
        void this.queue.enqueue(entity, () => this.runSave(entity, label, options), { isOk: (ok) => ok === true, label, after: dependency });
    }

    /**
     * Fire-and-forget INSERT that runs only after `ready` resolves. Use this when the row has a foreign
     * key to a row that **another** queue is still writing: pass that queue's {@link Settled} for the
     * parent. The INSERT is queued at once (so {@link Flush} waits for it) and the caller never waits;
     * only the save itself is held back. ({@link InsertAfter} is the same wait when both rows share this
     * queue.)
     */
    public InsertWhen(entity: BaseEntity, ready: Promise<void>): void {
        const label = this.labelFor('Insert', entity);
        const options = this.buildSaveOptions(false);
        void this.queue.Enqueue(entity, () => this.runSave(entity, label, options), { isOk: (ok) => ok === true, label, ready });
    }

    /**
     * Fire-and-forget UPDATE chained after the entity's INSERT. `applyMutation` (if given) runs INSIDE
     * the post-INSERT task — after `finalizeSave`'s reload — so its values always survive; the save is
     * force-persisted with `IgnoreDirtyState`. Pass no mutation only when the fields are already set
     * AND cannot race an in-flight INSERT.
     */
    public Update(entity: BaseEntity, applyMutation?: (entity: BaseEntity) => void): void {
        const label = this.labelFor('Update', entity);
        const options = this.buildSaveOptions(true);
        void this.queue.enqueue(entity, () => this.runSave(entity, label, options, applyMutation), { isOk: (ok) => ok === true, label });
    }

    /**
     * Fire-and-forget UPDATE like {@link Update}, that also waits for `dependency`'s pending tasks to
     * settle. Use this when the UPDATE writes a foreign key to `dependency` (a self-referencing pointer
     * to a row whose INSERT may still be in flight). `applyMutation` runs inside the task, after both
     * waits, so it can check `dependency.IsSaved` and fall back when the dependency's INSERT failed.
     */
    public UpdateAfter(entity: BaseEntity, dependency: BaseEntity, applyMutation?: (entity: BaseEntity) => void): void {
        const label = this.labelFor('Update', entity);
        const options = this.buildSaveOptions(true);
        void this.queue.Enqueue(entity, () => this.runSave(entity, label, options, applyMutation), { isOk: (ok) => ok === true, label, after: dependency });
    }

    private buildSaveOptions(ignoreDirtyState: boolean): EntitySaveOptions | undefined {
        if (!ignoreDirtyState && !this.saveReturnMode) {
            return undefined;
        }
        const options = new EntitySaveOptions();
        if (ignoreDirtyState) {
            options.IgnoreDirtyState = true;
        }
        if (this.saveReturnMode) {
            options.SaveReturnMode = this.saveReturnMode;
        }
        return options;
    }

    /**
     * Resolves once every save queued so far for `entity` has settled (at once when none is pending);
     * never rejects — a failed save is already logged here. For a caller that holds the entity's ID and
     * must write a dependent row (a foreign key to it) from a *different* queue: `InsertAfter` only
     * orders writes within this queue.
     */
    public Settled(entity: BaseEntity): Promise<void> {
        return this.queue.Settled(entity);
    }

    /** Awaits all pending saves and returns failure diagnostics. Call at the run/goal finalize boundary. */
    public Flush(): Promise<SerialTaskFlushResult> {
        return this.queue.flush();
    }

    /**
     * Applies the optional mutation, saves, and returns success — logging and swallowing both a
     * `false` result and a thrown error so a fire-and-forget save can never surface as an unhandled
     * rejection (failures are counted via the queue's `isOk`).
     */
    private async runSave(entity: BaseEntity, label: string, options?: EntitySaveOptions, applyMutation?: (entity: BaseEntity) => void): Promise<boolean> {
        try {
            if (applyMutation) {
                applyMutation(entity);
            }
            const ok = await this.save(entity, options);
            if (!ok) {
                this.logFailure(`${label} failed: ${this.saveError(entity)}`);
            }
            return ok;
        } catch (e) {
            this.logFailure(`${label} threw: ${e instanceof Error ? e.message : String(e)}`);
            return false;
        }
    }

    /** Saves the entity, outside the enqueuer's transaction when the queue was built with `detachFromTransaction`. */
    private save(entity: BaseEntity, options?: EntitySaveOptions): Promise<boolean> {
        const provider = entity.ProviderToUse;
        if (this.detachFromTransaction && provider?.RunOutsideAmbientTransaction) {
            return provider.RunOutsideAmbientTransaction(() => entity.Save(options));
        }
        return entity.Save(options);
    }

    /** Routes a failure message to the caller-supplied handler, or the global `LogError` by default. */
    private logFailure(message: string): void {
        if (this.onError) {
            this.onError(message);
        } else {
            LogError(message);
        }
    }

    private labelFor(op: 'Insert' | 'Update', entity: BaseEntity): string {
        let name = 'entity';
        try {
            name = entity.EntityInfo?.Name ?? 'entity';
        } catch {
            /* EntityInfo unavailable (e.g. a bare mock) — fall back to the generic label */
        }
        return `BaseEntitySaveQueue.${op}(${name})`;
    }

    private saveError(entity: BaseEntity): string {
        return entity.LatestResult?.CompleteMessage ?? 'Save returned false';
    }
}
