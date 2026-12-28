import { Subject, Subscription } from "rxjs";
import { BaseEntity, type EntityFieldState } from "./baseEntity";
import { CrossEntityPolicyEngine, type CrossEntityBatchItem } from "./crossEntityPolicyEngine";
import { DocumentNumberingEngine } from "./documentNumberingEngine";
import { ValidationResult } from "./entityInfo";
import { EntityLifecyclePolicyEngine } from "./entityLifecyclePolicy";
import type { IMetadataProvider } from "./interfaces";
import { LogError, LogStatus } from "./logging";
import { LocalCacheManager } from "./localCacheManager";

/**
 * Internal class used by TransactionGroupBase and sub-classes to manage individual transactions
 */
export class TransactionItem {
    private _instruction: string; // gql or sql or similar having the actual instructions to execute
    private _vars: any; // variables to pass to the gql or sql
    /**
     * Callback function to call when the transaction is complete
     * @param result The result of the transaction - a row/record with field name/value pairs
     * @param success Whether the transaction completed successfully
     */
    private _callBack: (result: Record<string, any>, success: boolean) => void;
    private _extraData: any // any additional stuff that is needed for processing by the provider
    private _baseEntity: BaseEntity; // the base entity object that this transaction is associated with
    private _operationType: 'Create' | 'Update' | 'Delete';
    public PrepareBeforeSubmit?: () => Promise<void>;
    public RevertAfterRollback?: () => void;
    /**
     * Optional cleanup callback invoked exactly once if this item is cancelled or pruned
     * before execution (for example via {@link TransactionGroupBase.CancelPendingTransaction},
     * {@link TransactionGroupBase.CancelPendingItems}, or {@link ShouldExecuteBeforeSubmit}).
     * Providers use this to release any per-item state acquired at queue time (such as
     * refresh suspension).
     */
    public OnCancel?: () => void;
    private _extraCancelHooks: Array<() => void> = [];
    /**
     * Item-scoped in-transaction after-save hooks registered for this specific queued operation
     * so cancelling/replacing an earlier item never retains stale callbacks (R9-M2).
     */
    public InTransactionAfterSaveHooks?: Array<(result: unknown) => Promise<void>>;
    /**
     * Registers an additional cleanup hook invoked exactly once when this item is cancelled,
     * pruned, or aborted prior to execution (for example unsubscribing transaction-group listeners).
     */
    public AddCancelHook(cb: () => void): void {
        this._extraCancelHooks.push(cb);
    }
    /**
     * Invokes {@link OnCancel} and any hooks registered via {@link AddCancelHook} exactly once.
     */
    public InvokeCancelHooks(): void {
        const primary = this.OnCancel;
        this.OnCancel = undefined;
        const extras = this._extraCancelHooks.splice(0, this._extraCancelHooks.length);
        try {
            primary?.();
        } catch (err) {
            LogError(err);
        }
        for (const hook of extras) {
            try {
                hook();
            } catch (err) {
                LogError(err);
            }
        }
    }
    /**
     * Optional predicate evaluated inside the group's database transaction after
     * {@link PrepareBeforeSubmit} and before {@link CheckBeforeSubmit} / `HandleSubmit`.
     * Returning `false` prunes this item from execution (invoking {@link OnCancel} once)
     * without rolling back the rest of the transaction group.
     */
    public ShouldExecuteBeforeSubmit?: () => Promise<boolean>;
    /**
     * Optional post-commit hook invoked after `CommitGroupTransaction()` succeeds.
     */
    public OnAfterCommit?: () => void;
    /**
     * Optional check that runs inside the group's database transaction, after every item's
     * {@link PrepareBeforeSubmit} and before any item's statement executes. Returning `false`
     * rejects the whole group: nothing is written, the transaction rolls back, and
     * {@link TransactionGroupBase.Submit} returns `false`. The check reports its own reason on the
     * item's entity result before returning `false`.
     *
     * Database providers set this on an update queued with field-level concurrency checking on
     * (`ConcurrencyCheck` of `'log'` or `'enforce'`), so the stored row is read under a lock that
     * the group's transaction holds until it commits or rolls back.
     */
    public CheckBeforeSubmit?: () => Promise<boolean>;
    /**
     * The entity's own check on a queued save or delete ({@link BaseEntity.PrepareQueuedWriteCheck}).
     * It works like {@link CheckBeforeSubmit}, but every item's entity check runs before any item's
     * `CheckBeforeSubmit`. A lock an entity check takes is then always taken before the row locks of
     * the other checks, whatever the order of the items, so the two kinds of lock cannot deadlock.
     */
    public EntityCheckBeforeSubmit?: () => Promise<boolean>;

    public get Vars(): any {
        return this._vars;
    }
    public set Vars(value: any) {
        this._vars = value;
    }
    public get ExtraData(): any {
        return this._extraData;
    }
    public get Instruction(): string {
        return this._instruction;
    }
    public set Instruction(value: string) {
        this._instruction = value;
    }
    /**
     * Callback function that gets called when the transaction is complete
     * @returns A function that takes a result object (database row) and a success boolean
     */
    public get CallBack(): (result: Record<string, any>, success: boolean) => void {
        return this._callBack;
    }
    public get BaseEntity(): BaseEntity {
        return this._baseEntity;
    }   
    public get OperationType(): 'Create' | 'Update' | 'Delete' {
        return this._operationType; 
    }

    /**
     * Creates a new TransactionItem
     * @param baseEntity The base entity object this transaction is associated with
     * @param operationType The type of operation (Create, Update, Delete)
     * @param instruction The SQL or GraphQL instruction to execute
     * @param vars Variables to pass to the SQL or GraphQL
     * @param extraData Additional data needed for processing by the provider
     * @param callBack Callback function that gets called when the transaction completes
     */
    constructor (baseEntity: BaseEntity, operationType: 'Create' | 'Update' | 'Delete', instruction: string, vars: any, extraData: any, callBack: (result: Record<string, any>, success: boolean) => void) {
        this._operationType = operationType;
        this._baseEntity = baseEntity;
        this._instruction = instruction;
        this._vars = vars;
        this._extraData = extraData;
        this._callBack = callBack;
    }
}

/**
 * Tracks the individual transactions within a transaction group and their commit results
 */
export class TransactionResult {
    Transaction: TransactionItem;
    Result: any;
    /**
     * True if the transaction was successful, false if it failed. If it failed, check the TransactionItem's BaseEntity.ResultHistory and BaseEntity.LatestResult
     */
    Success: boolean;

    constructor(transaction: TransactionItem, result: any, success: boolean) {
        this.Transaction = transaction;
        this.Result = result;
        this.Success = success;
    }
}


/**
 * Used internally within the transaction group to manage the preprocessing of entities before a transaction is submitted
 */
export class TransactionPreprocessingItem {
    entity: BaseEntity;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
    complete: boolean = false;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
    completionPromise: Promise<void>;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
    fail?: (error: unknown) => void;
    Cleanup?: () => void;

    constructor(entity: BaseEntity, completionPromise: Promise<void>) {
        this.entity = entity;
        this.completionPromise = completionPromise;
    }
}

/**
 * This class is used to encapsulate the concept of a variable to be used within a transaction group. This is designed to allow for the flow
 * of data from one item in a transaction group to another. For example say you had a transaction group where you are creating a new record in 
 * EntityA and you wanted to get the newly created ID value from that record and then set it into a field called "EntityA_ID" in a record in EntityB.
 * You can do this by telling the TransactionGroup about these variables with the AddVariable() method in the TransactionGroupBase/sub-classes.
 */
export class TransactionVariable {
    private _name: string;
    private _entityObject: BaseEntity;
    private _fieldName: string;
    private _type: 'Define' | 'Use';
    private _processedValue: any;
    private _isProcessed: boolean = false;

    public get Name(): string {
        return this._name;
    }
    public get EntityObject(): BaseEntity {
        return this._entityObject;
    }
    public get FieldName(): string {
        return this._fieldName;
    }
    public get Type(): 'Define' | 'Use' {
        return this._type;
    }

    /**
     * Indicates if the variable has been processed. This is only true after the transaction group has been submitted and the results have been mapped back to the variables.
     */
    public get IsProcessed(): boolean {
        return this._isProcessed;
    }

    /**
     * Processed Value is only available after the related transaction item has been executed and the results have been mapped back to the variables that are related to that transaction item.
     */
    public get ProcessedValue(): any {
        return this._processedValue;
    }
    public set ProcessedValue(value: any) {
        this._processedValue = value;
        this._isProcessed = true;
    }

    /**
     * Clears the processed value and marks this variable unprocessed.
     */
    public Reset(): void {
        this._processedValue = undefined;
        this._isProcessed = false;
    }

    constructor(name: string, entityObject: BaseEntity, fieldName: string, type: 'Define' | 'Use') {
        this._name = name;
        this._entityObject = entityObject;
        this._fieldName = fieldName;
        this._type = type;
    }
}

/**
 * TransactionGroup is a class that handles the bundling of multiple transactions into a single request. The provider handles
 * the implementation details. If a transaction group is provided to the baseEntity object before either Save() or Delete() is called
 * instead of just immediately executing its SQL or GQL, it provides the instructions to the TransactionGroup object instead.
 *
 * Then, whenever the TransactionGroup object instance has its Submit() method called, all of the requests will be bundled into a single
 * request and handled. For example in the case of the GraphQLDataProvider, we queue up all of the GQL statements for all of the 
 * mutations and send them across as a single GraphQL request. The GraphQL server handles the actual DB transaction stuff.
 * 
 * TransactionGroup will call a callback function, if provided, after the transaction has either completed succesfully or failed. 
 * If it is succesful, for Save() method calls, the latest data for that record will be provided back. 
 * For Delete() method calls, the callback will be called with no data.
 * 
 * This class is the base class for managing a group of transactions and submitting it to the provider so it can be handled as an ATOMic transaction
 */
export abstract class TransactionGroupBase {
    private _pendingTransactions: TransactionItem[] = [];
    private _variables: TransactionVariable[] = [];
    private _status: 'Pending' | 'In Progress' | 'Complete' | 'Failed' = 'Pending';
    private _aborted: boolean = false;
    private _batchedSubmit: boolean = false;
    private _lifecycleCleanupHooks: Array<() => void> = [];
    private _beforeSubmitHooks: Array<() => Promise<void>> = [];
    private _preTransactionLockRunners: Map<string, <T>(fn: () => Promise<T>) => Promise<T>> = new Map();

    /**
     * `true` once {@link Abort} has terminally cancelled this transaction group so late
     * registrations and `Submit(true)` retries are rejected (R12-M4).
     */
    public get IsAborted(): boolean {
        return this._aborted;
    }

    /**
     * Registers a named lock wrapper invoked in deterministic lexicographical key order BEFORE
     * `BeginGroupTransaction()` on every `Submit()` attempt. Wrapping the entire submission body
     * preserves async-context lock ownership (e.g. Node `AsyncLocalStorage`) across hooks so
     * reentrant work inside the submitting group never deadlocks (R10-H1, R11-H1).
     */
    public RegisterPreTransactionLock(lockKey: string, withLock: <T>(fn: () => Promise<T>) => Promise<T>): void {
        if (this._aborted) {
            return;
        }
        if (!this._preTransactionLockRunners.has(lockKey)) {
            this._preTransactionLockRunners.set(lockKey, withLock);
        }
    }

    /**
     * Registers a cleanup callback invoked in `Submit()`'s `finally` block once this group
     * settles (commits, fails, or throws) or immediately upon {@link Abort}. Used by
     * cross-operation coordinators to release per-group tracking state and unblock waiting writers.
     */
    public RegisterLifecycleCleanup(cb: () => void): void {
        if (this._aborted) {
            try {
                cb();
            } catch (err) {
                LogError(err);
            }
            return;
        }
        this._lifecycleCleanupHooks.push(cb);
    }

    /**
     * Registers an asynchronous pre-submit hook executed inside `Submit()` after
     * `BeginGroupTransaction()` and before `preparePendingTransactions()`,
     * `pruneSkippedPendingTransactions()`, `checkPendingTransactions()`, and `HandleSubmit()`.
     * Runs even when the group initially has zero pending statements (e.g. a reuse group whose
     * required link was deleted by an earlier committing group — R9-H2).
     */
    public RegisterBeforeSubmitHook(cb: () => Promise<void>): void {
        if (this._aborted) {
            return;
        }
        this._beforeSubmitHooks.push(cb);
    }

    /**
     * Returns a snapshot of pending {@link TransactionItem}s currently queued for `entity`.
     */
    public GetPendingItemsForEntity(entity: BaseEntity): ReadonlyArray<TransactionItem> {
        return this._pendingTransactions.filter((t) => t.BaseEntity === entity);
    }

    /**
     * Returns a snapshot of all pending {@link TransactionItem}s currently queued in this group.
     */
    public GetAllPendingItemsSnapshot(): ReadonlyArray<TransactionItem> {
        return [...this._pendingTransactions];
    }

    /**
     * Aborts an unsubmitted `'Pending'` or previously `'Failed'` transaction group, cancelling
     * every queued item (invoking its cancel hooks exactly once), clearing registered hooks,
     * detaching entities, transitioning the group to `'Failed'`, and running lifecycle cleanup
     * hooks (R9-M4, R11-M4).
     */
    public Abort(): void {
        if (this._status !== 'Pending' && this._status !== 'Failed') {
            return;
        }
        this._aborted = true;
        const items = this._pendingTransactions.splice(0, this._pendingTransactions.length);
        this._inTransactionAfterSaveHooks.clear();
        this._beforeSubmitHooks.length = 0;
        this._preTransactionLockRunners.clear();
        for (const item of items) {
            item.InvokeCancelHooks();
            if (item.BaseEntity.TransactionGroup === this) {
                item.BaseEntity.TransactionGroup = null;
            }
        }
        this._status = 'Failed';
        this.runLifecycleCleanupHooks();
    }

    private runLifecycleCleanupHooks(): void {
        const hooks = this._lifecycleCleanupHooks.splice(0, this._lifecycleCleanupHooks.length);
        for (const hook of hooks) {
            try {
                hook();
            } catch (err) {
                LogError(err);
            }
        }
    }

    private invokeCancelOnce(item: TransactionItem): void {
        item.InvokeCancelHooks();
    }

    /**
     * Opt-in: when true, a provider implementation MAY execute the group's items as a single
     * multi-statement round trip to the database instead of one round trip per item — the same
     * statements, in the same order, inside the same transaction, with per-item results still
     * returned. Semantics are identical to the sequential submit; only the wire shape changes.
     *
     * Default false, so existing callers are byte-for-byte unaffected. Callers that enrol large
     * numbers of independent items (e.g. a sync engine's write batches) set this to collapse
     * N round trips into one. Providers that do not implement a batched path ignore the flag.
     *
     * Note: groups that use {@link Variables} have cross-item dependencies (a later item reads a
     * value produced by an earlier one) and are always executed sequentially regardless of this
     * flag — a single round trip cannot feed one statement's output into the next statement's
     * client-side rendering.
     */
    public get BatchedSubmit(): boolean {
        return this._batchedSubmit;
    }
    public set BatchedSubmit(value: boolean) {
        this._batchedSubmit = value;
    }

    protected get PendingTransactions(): TransactionItem[] {
        return this._pendingTransactions;
    }

    public get Status(): 'Pending' | 'In Progress' | 'Complete' | 'Failed' {
        return this._status;
    }

    /**
     * The array of variables that are to be used within the transaction group. These are used to pass data from one transaction item to another. See documentation on @class TransactionVariable
     */
    public get Variables(): TransactionVariable[] {
        return this._variables;
    }

    /**
     * Adds a new variable to the transaction group.
     */
    public AddVariable(newVariable: TransactionVariable) {
        this.assertAcceptingEnrollment('AddVariable');
        this._variables.push(newVariable);
    }

    // RxJS Subject to notify about transaction status
    private transactionNotifier = new Subject<{ success: boolean; results?: TransactionResult[]; error?: any }>();

    // Expose transaction notifications as an observable
    public get TransactionNotifications$() {
        return this.transactionNotifier.asObservable();
    }

    /**
     * Notifies observers about transaction success or failure
     * @param success Whether the transaction was successful
     * @param results The transaction results (if applicable)
     * @param error Any error that occurred (if applicable)
     */
    private notifyTransactionStatus(success: boolean, results?: TransactionResult[], error?: any) {
        this.transactionNotifier.next({ success, results, error });
    }

    private _preprocessingItems: TransactionPreprocessingItem[] = [];
    private _waitingForPreprocessing: boolean = false;
    private _runningBeforeSubmitHooks: boolean = false;
    private _afterSaveHooksStarted: boolean = false;
    private _inTransactionAfterSaveHooks = new Map<BaseEntity, Array<(result: unknown) => Promise<void>>>();
    private _variableMutationSnapshots: Array<{ entity: BaseEntity; fieldName: string; state: EntityFieldState }> = [];

    /** Each variable's value as it was just before the current attempt's statements ran. */
    private _variableStatesBeforeAttempt = new Map<TransactionVariable, { isProcessed: boolean; value: TransactionVariable['ProcessedValue'] }>();

    /**
     * Optional timeout in milliseconds for entity preprocessing promises.
     * When greater than 0, a preprocessing registration that does not settle within this window
     * rejects so `Submit()` transitions to `'Failed'`.
     */
    public PreprocessingTimeoutMs: number = 0;

    /**
     * Verifies the transaction group can accept new items, variables, or hooks. Rejects enrollment
     * while a submission is in progress (except when a pre-registered entity finishes preprocessing
     * before submission phases start) or after completion.
     */
    private assertAcceptingEnrollment(operation: string, allowRegisteredPreprocessingEntity?: BaseEntity): void {
        if (this._aborted) {
            throw new Error(`TransactionGroup has been aborted and cannot accept ${operation}`);
        }
        if (this._status === 'Complete') {
            throw new Error(`Cannot call ${operation} on a TransactionGroup that is already Complete`);
        }
        if (this._status === 'In Progress') {
            if (this._runningBeforeSubmitHooks) {
                return;
            }
            if (
                allowRegisteredPreprocessingEntity &&
                this._waitingForPreprocessing &&
                this._preprocessingItems.some(item => item.entity === allowRegisteredPreprocessingEntity)
            ) {
                return;
            }
            throw new Error(`Cannot call ${operation} on a TransactionGroup while Submit is In Progress`);
        }
    }

    /** True while the running submission holds an item for `entity` and has not started its after-save hooks. */
    private isAwaitingAfterSaveHooks(entity: BaseEntity): boolean {
        return this._status === 'In Progress'
            && !this._afterSaveHooksStarted
            && this._pendingTransactions.some(item => item.BaseEntity === entity);
    }

    /**
     * Enlists an async hook (such as a `SubtypeSelector.Driver` `AfterSave` callback) to be awaited
     * inside the open group transaction after item SQL execution and PK hydration, before
     * `CommitGroupTransaction()` commits. If the hook throws, the group transaction rolls back.
     * While `Submit()` is running, only an entity whose item is part of that submission can enlist a
     * hook, and only until the hooks start running.
     */
    public RegisterInTransactionAfterSave(entity: BaseEntity, hook: (result: unknown) => Promise<void>): void {
        if (this._aborted) {
            return;
        }
        if (!this.isAwaitingAfterSaveHooks(entity)) {
            this.assertAcceptingEnrollment('RegisterInTransactionAfterSave', entity);
        }
        // Bind to the entity's latest queued Save TransactionItem when present so coalescing or
        // cancelling a superseded Save drops its after-save hook cleanly (R9-M2).
        for (let i = this._pendingTransactions.length - 1; i >= 0; i--) {
            const candidate = this._pendingTransactions[i];
            if (candidate.BaseEntity === entity && candidate.OperationType !== 'Delete') {
                if (!candidate.InTransactionAfterSaveHooks) {
                    candidate.InTransactionAfterSaveHooks = [];
                }
                candidate.InTransactionAfterSaveHooks.push(hook);
                return;
            }
        }
        let list = this._inTransactionAfterSaveHooks.get(entity);
        if (!list) {
            list = [];
            this._inTransactionAfterSaveHooks.set(entity, list);
        }
        list.push(hook);
    }
    /**
     * If an entity object needs to conduct any type of asynchronous preprocessing before a transaction is submitted, it must notify its transaction group
     * that it is doing so with this method. This causes the TransactionGroup to wait for all preprocessing to be completed before submitting the transaction.
     * This method checks to see if an the entity has already been registered for preprocessing and if so, does nothing.
     * @param entity 
     */
    public RegisterPreprocessing(entity: BaseEntity): void {
        if (!(this._status === 'In Progress' && this._waitingForPreprocessing)) {
            this.assertAcceptingEnrollment('RegisterPreprocessing');
        }
        const existingEntry = this._preprocessingItems.find((i) => i.entity === entity);
        if (!existingEntry) {
            let resolveFn!: () => void;
            let rejectFn!: (err: unknown) => void;
            let settled = false;
            let subscription: Subscription | null = null;
            let timeoutHandle: ReturnType<typeof setTimeout> | null = null;

            const cleanup = (): void => {
                if (subscription) {
                    subscription.unsubscribe();
                    subscription = null;
                }
                if (timeoutHandle !== null) {
                    clearTimeout(timeoutHandle);
                    timeoutHandle = null;
                }
            };

            const preprocessingPromise = new Promise<void>((resolve, reject) => {
                resolveFn = resolve;
                rejectFn = reject;
            });
            // Prevent unhandled rejection warnings if FailPreprocessing fires before Submit() awaits.
            preprocessingPromise.catch(() => {});

            const newItem = new TransactionPreprocessingItem(entity, preprocessingPromise);
            newItem.Cleanup = cleanup;
            newItem.fail = (error: unknown) => {
                if (!settled) {
                    settled = true;
                    newItem.complete = true;
                    cleanup();
                    rejectFn(error instanceof Error ? error : new Error(String(error ?? 'Preprocessing failed')));
                }
            };

            subscription = entity.RegisterEventHandler((e) => {
                if (e.type === 'transaction_ready' && e.baseEntity === entity && !settled) {
                    settled = true;
                    newItem.complete = true;
                    cleanup();
                    resolveFn();
                }
            });

            if (this.PreprocessingTimeoutMs > 0) {
                timeoutHandle = setTimeout(() => {
                    newItem.fail?.(
                        new Error(
                            `TransactionGroup preprocessing timed out after ${this.PreprocessingTimeoutMs}ms for ${entity.EntityInfo?.Name ?? 'entity'}`
                        )
                    );
                }, this.PreprocessingTimeoutMs);
            }

            this._preprocessingItems.push(newItem);
        }
    }

    /**
     * Marks a registered preprocessing entity as failed, rejecting its preprocessing promise
     * and releasing its event subscription.
     */
    public FailPreprocessing(entity: BaseEntity, error?: unknown): void {
        const found = this._preprocessingItems.find((i) => i.entity === entity);
        if (found?.fail) {
            found.fail(error ?? new Error(`Preprocessing failed for ${entity.EntityInfo?.Name ?? 'entity'}`));
        }
    }

    /**
     * Indicates whether all of the entities that have registered with this transaction group have completed their preprocessing
     * @returns 
     */
    public PreprocessingComplete(): boolean {
        if (this._preprocessingItems.length === 0)
            return true;
        else
            return this._preprocessingItems.every((i) => i.complete);
    }

    /**
     * Waits for all registered preprocessing items — including any registered while earlier items
     * are awaiting — to complete, rejecting if any preprocessing item fails or times out.
     */
    protected async waitForPreprocessing(): Promise<void> {
        try {
            while (this._preprocessingItems.length > 0) {
                const batch = this._preprocessingItems.slice();
                await Promise.all(batch.map(item => item.completionPromise));
                const awaited = new Set(batch);
                this._preprocessingItems = this._preprocessingItems.filter(item => !awaited.has(item));
            }
        }
        catch (e) {
            for (const item of this._preprocessingItems) {
                item.Cleanup?.();
            }
            this._preprocessingItems = [];
            const message = e instanceof Error ? e.message : String(e);
            LogError(`Error during preprocessing TransactionGroupBase. Error: ${message}`);
            throw e;
        }
    }

    /**
     * This is used by the BaseEntity/Provider objects to manage transactions on your behalf. 
     * WARNING: Do NOT directly call this method. Instead set the TransactionGroup property on
     * the @BaseEntity class to make an entity object part of a transaction group.
     * @param transaction 
     */
    public AddTransaction(transaction: TransactionItem): void {
        if (this._aborted) {
            // R12-M4: Reject late registrations from an async Save()/Delete() that raced with Abort()
            // so aborted groups never accept new work or commit on Submit(true).
            transaction.InvokeCancelHooks();
            if (transaction.BaseEntity.TransactionGroup === this) {
                transaction.BaseEntity.TransactionGroup = null;
            }
            throw new Error('TransactionGroup has been aborted and cannot accept new transactions');
        }
        this.assertAcceptingEnrollment('AddTransaction', transaction.BaseEntity);
        this._pendingTransactions.push(transaction);
    }

    /**
     * Removes any pending queued transaction(s) for `entity` while the group is still `'Pending'`.
     * Used when a later operation in the same group supersedes an earlier queued `Create` for an
     * unsaved entity (which cannot be passed to `DatabaseProviderBase.Delete()` because it has not
     * been persisted yet).
     * @returns `true` if at least one pending transaction for `entity` was removed.
     */
    public CancelPendingTransaction(entity: BaseEntity): boolean {
        if (this._status !== 'Pending') {
            return false;
        }
        const removed: TransactionItem[] = [];
        this._pendingTransactions = this._pendingTransactions.filter((t) => {
            if (t.BaseEntity === entity) {
                removed.push(t);
                return false;
            }
            return true;
        });
        this._inTransactionAfterSaveHooks.delete(entity);
        if (removed.length > 0) {
            for (const item of removed) {
                this.invokeCancelOnce(item);
            }
            entity.TransactionGroup = null;
            return true;
        }
        return false;
    }

    /**
     * Removes specific pending {@link TransactionItem} instance(s) while the group is still
     * `'Pending'`, invoking each removed item's {@link TransactionItem.OnCancel} hook exactly
     * once. An entity's `TransactionGroup` reference is cleared only if it has no remaining
     * pending items in this group.
     * @returns `true` if at least one pending item was removed.
     */
    public CancelPendingItems(items: ReadonlyArray<TransactionItem>, detachEntityIfEmpty: boolean = true): boolean {
        if (this._status !== 'Pending' || items.length === 0) {
            return false;
        }
        const toRemove = new Set<TransactionItem>(items);
        const removed: TransactionItem[] = [];
        this._pendingTransactions = this._pendingTransactions.filter((t) => {
            if (toRemove.has(t)) {
                removed.push(t);
                return false;
            }
            return true;
        });
        if (removed.length === 0) {
            return false;
        }
        const remainingEntities = new Set<BaseEntity>(this._pendingTransactions.map((t) => t.BaseEntity));
        for (const item of removed) {
            this.invokeCancelOnce(item);
            if (!remainingEntities.has(item.BaseEntity)) {
                this._inTransactionAfterSaveHooks.delete(item.BaseEntity);
                if (detachEntityIfEmpty && item.BaseEntity.TransactionGroup === this) {
                    item.BaseEntity.TransactionGroup = null;
                }
            }
        }
        return true;
    }

    /**
     * Subclasses of the TransactionGroupBase class must implement this method to handle the actual transaction submission which is provider-specific.
     */
    protected abstract HandleSubmit(): Promise<TransactionResult[]>;

    /**
     * Helper method for sub-classes to map a variable to a position in the pending transactions array
     * @param variable 
     * @returns 
     */
    protected MapVariableEntityObjectToPosition(variable: TransactionVariable): number {
        const index = this._pendingTransactions.findIndex((t) => {
            return t.BaseEntity === variable.EntityObject
        });
        return index;
    }

    /**
     * Submits the transaction group to the provider for handling. The provider will handle the actual transaction and call the callback functions
     * @returns true if the transaction was successful, false if it failed. If the method fails, check each of the individual BaseEntity objects within
     * the TransactionGroup for their result histories using BaseEntity.ResultHistory and BaseEntity.LatestResult
     * @param allowRetryOfFailedTransaction If true, the transaction group will be resubmitted even if it has failed. If false, the transaction group will not be resubmitted if it has failed.
     */
    public async Submit(allowRetryOfFailedTransaction: boolean = false): Promise<boolean> {
        if (this._aborted) {
            throw new Error('TransactionGroup has been aborted and cannot be submitted');
        }
        if (this.Status === 'Complete') {
            throw new Error('TransactionGroup has already been completed');
        }
        else if (this.Status === 'In Progress') {
            throw new Error('TransactionGroup is already in progress');
        }
        else if (this.Status === 'Failed') {
            if (!allowRetryOfFailedTransaction) {
                throw new Error('TransactionGroup has failed and cannot be resubmitted unless allowRetryOfFailedTransaction is set to true');
            }
            else {
                // the caller has specifid that we can retry the transaction even if it has failed, log this and continue
                LogStatus('TransactionGroupBase.Submit', 'TransactionGroup is in a failed state, resubmitting');
            }
        }

        this._status = 'In Progress';
        this._variableStatesBeforeAttempt.clear();
        this._afterSaveHooksStarted = false;
        let committed = false;
        let rolledBack = false;
        let pendingBeforeSkip: TransactionItem[] | null = null;
        let skippedThisAttempt: TransactionItem[] = [];
        const rollbackGroupOnce = async (): Promise<void> => {
            if (committed || rolledBack) {
                return;
            }
            rolledBack = true;
            try {
                await this.RollbackGroupTransaction();
            } catch (rollbackErr) {
                LogError(rollbackErr);
            }
            // R12-M3: Revert BOTH active and attempt-skipped items that ran PrepareBeforeSubmit().
            this.revertPendingTransactions(skippedThisAttempt);
            this.revertVariablesAndMutations();
        };

        let submittedItems: TransactionItem[] = [];
        try {
            // Wait for all preprocessing to be complete
            this._waitingForPreprocessing = true;
            try {
                await this.waitForPreprocessing();
            } finally {
                this._waitingForPreprocessing = false;
            }

            if (this._pendingTransactions.length > 0 || this._beforeSubmitHooks.length > 0) {
                return await this.runWithPreTransactionLocks(async (): Promise<boolean> => {
                    try {
                        await this.preEvaluateCrossEntityPolicies();
                        await this.BeginGroupTransaction();
                        this._runningBeforeSubmitHooks = true;
                        try {
                            await this.runBeforeSubmitHooks();
                        } finally {
                            this._runningBeforeSubmitHooks = false;
                        }
                        await this.preparePendingTransactions();

                        // R11-H3: Evaluate conditional skips for THIS attempt without permanently
                        // discarding skipped items until CommitGroupTransaction succeeds, so a failed
                        // attempt retried via Submit(true) re-evaluates skipped items against fresh DB state.
                        pendingBeforeSkip = [...this._pendingTransactions];
                        const { activeItems, skippedItems } = await this.evaluateSkippedPendingTransactions();
                        skippedThisAttempt = skippedItems;
                        if (skippedItems.length > 0) {
                            this._pendingTransactions = activeItems;
                        }
                        submittedItems = [...this._pendingTransactions];

                        if (this._pendingTransactions.length === 0) {
                            await this.CommitGroupTransaction();
                            committed = true;
                            this.finalizeSkippedPendingTransactions(skippedThisAttempt);
                            this._status = 'Complete';
                            return true;
                        }

                        if (!(await this.checkPendingTransactions())) {
                            await rollbackGroupOnce();
                            await this.failRejectedGroup();
                            this._status = 'Failed';
                            return false;
                        }

                        this.captureVariableStates();

                        // subclass handles the actual submit implementation whatever that does
                        const results: TransactionResult[] = await this.HandleSubmit();

                        // now, see if there are any false values for results[x].Success, if so, roll back and return false
                        const overallSuccess = results.every(r => r.Success);

                        const cache = LocalCacheManager.Instance;
                        const owners = cache.IsInitialized ? this.entityProviders(results) : [];
                        for (const owner of owners) {
                            cache.BeginEntityEventBatch(owner);
                        }
                        let batchCommitted = false;
                        try {
                            if (overallSuccess) {
                                // 1. Run per-item in-transaction callbacks (PK hydration, ValidateDeleteResult,
                                //    OnDurableAfterSaveExecute, OnSaveCompleted, OnAfterSaveExecute) and
                                //    in-transaction subtype AfterSave hooks while the group transaction is still
                                //    open so durable SQL writes enlist atomically and any failure rolls back.
                                await this.runInTransactionResults(results, true);

                                // 2. Commit the database transaction BEFORE non-durable post-commit hooks,
                                //    entity finalization notifications (PostSave hooks), and EndEntityEventBatch.
                                await this.CommitGroupTransaction();
                                committed = true;
                                this.finalizeSkippedPendingTransactions(skippedThisAttempt);

                                // 3. Run per-item post-commit hooks now that COMMIT has succeeded.
                                this.runPostCommitHooks(results);

                                // 4. Finalize entities and notify subscribers now that COMMIT has succeeded.
                                this._variableMutationSnapshots = [];
                                this.notifyTransactionStatus(true, results);
                                batchCommitted = true;
                                this._status = 'Complete';
                                return true;
                            } else {
                                // Release DB locks immediately via ROLLBACK before invoking failure callbacks
                                // and waiting on cache invalidation.
                                await rollbackGroupOnce();
                                try {
                                    await this.runInTransactionResults(results, false);
                                    this.notifyTransactionStatus(false, results);
                                } finally {
                                    this._status = 'Failed';
                                }
                                return false;
                            }
                        } catch (innerErr) {
                            // Ensure DB locks are released BEFORE EndEntityEventBatch runs in finally.
                            await rollbackGroupOnce();
                            throw innerErr;
                        } finally {
                            for (const owner of owners) {
                                await cache.EndEntityEventBatch(owner, batchCommitted);
                            }
                        }
                    } catch (lockBodyErr) {
                        // R12-M2: Always roll back the open DB transaction BEFORE unwinding and
                        // releasing pre-transaction locks so waiting writers never observe an open TX.
                        await rollbackGroupOnce();
                        throw lockBodyErr;
                    }
                });
            }
            else {
                // there are no transactions to submit, so we just return true and go back to pending since there were no transactions
                LogStatus('No transactions to submit, switching status back to Pending');
                this._status = 'Pending';
                return true;
            }
        }
        catch (err) {
            await rollbackGroupOnce();
            console.error(err);
            // it failed, so we have to call the callback functions with the error
            const failureItems = submittedItems.length > 0 ? submittedItems : this._pendingTransactions;
            for (let i = 0; i < failureItems.length; i++) {
                try {
                    await failureItems[i].CallBack(err, false);
                } catch (cbErr) {
                    LogError(cbErr);
                }
            }

            this.notifyTransactionStatus(false, undefined, err);
            this._status = 'Failed';
            return false;
        }
        finally {
            // R11-H3: If this attempt did not commit, restore any items skipped during this attempt
            // so Submit(true) retries re-evaluate them against fresh state (and Abort() can cancel them).
            if (!committed && pendingBeforeSkip !== null && skippedThisAttempt.length > 0) {
                this._pendingTransactions = pendingBeforeSkip;
            }
            CrossEntityPolicyEngine.Instance.ClearTransactionGroupScope(this);
            // Retain hooks/subscriptions on failed attempts so Submit(true) retries preserve full
            // validation, before-submit reconciliation, and entity finalization (R10-H5).
            if (committed) {
                this._inTransactionAfterSaveHooks.clear();
                this._beforeSubmitHooks.length = 0;
                this._preTransactionLockRunners.clear();
                this.runLifecycleCleanupHooks();
            }
        }
    }

    /**
     * Optional hook for database-backed subclasses to open a provider-scoped transaction (or
     * nested savepoint) before {@link HandleSubmit} executes statements.
     *
     * NOTE: Keep overrides non-`async` in their synchronous prefix when delegating to
     * `provider.BeginTransaction()` so `TransactionAffinity.Claim()` binds the caller's async
     * execution context before the first `await`.
     */
    protected BeginGroupTransaction(): Promise<void> {
        return Promise.resolve();
    }

    /**
     * Optional hook for database-backed subclasses to commit the transaction opened in
     * {@link BeginGroupTransaction} after {@link runInTransactionResults} finishes and before
     * entity finalization notifications and cache batch flushing run.
     */
    protected async CommitGroupTransaction(): Promise<void> {
        // Default no-op for non-DB subclasses (e.g., GraphQLTransactionGroup)
    }

    /**
     * Optional hook for database-backed subclasses to roll back an open group transaction on
     * statement or callback failure. Implementations MUST be idempotent.
     */
    protected async RollbackGroupTransaction(): Promise<void> {
        // Default no-op for non-DB subclasses (e.g., GraphQLTransactionGroup)
    }

    /**
     * Runs each result's per-item callback and any registered in-transaction subtype AfterSave
     * hooks while the group transaction is still open (when `groupSucceeded === true`), or invokes
     * per-item failure callbacks after rollback (when `groupSucceeded === false`).
     *
     * Entity finalization (`notifyTransactionStatus`) and `LocalCacheManager.EndEntityEventBatch`
     * intentionally run in {@link Submit} *after* {@link CommitGroupTransaction} /
     * {@link RollbackGroupTransaction} settles so database locks are never held across post-save
     * hooks or cross-process cache locks.
     */
    private async runInTransactionResults(results: TransactionResult[], groupSucceeded: boolean): Promise<void> {
        for (const result of results) {
            const effectiveSuccess = groupSucceeded && result.Success;
            if (!groupSucceeded) {
                try {
                    await result.Transaction.CallBack(result.Result, effectiveSuccess);
                } catch (cbErr) {
                    LogError(cbErr);
                }
            } else {
                await result.Transaction.CallBack(result.Result, effectiveSuccess);
            }
        }
        if (groupSucceeded) {
            this._afterSaveHooksStarted = true;
            for (const result of results) {
                if (!result.Success || result.Transaction.OperationType === 'Delete') {
                    continue;
                }
                const itemHooks = result.Transaction.InTransactionAfterSaveHooks;
                if (itemHooks) {
                    for (const hook of itemHooks) {
                        await hook(result.Result);
                    }
                }
                const hooks = this._inTransactionAfterSaveHooks.get(result.Transaction.BaseEntity);
                if (hooks) {
                    for (const hook of hooks) {
                        await hook(result.Result);
                    }
                }
            }
        }
    }

    private runPostCommitHooks(results: TransactionResult[]): void {
        for (const result of results) {
            if (!result.Success) {
                continue;
            }
            try {
                result.Transaction.OnAfterCommit?.();
            } catch (hookErr) {
                LogError(hookErr);
            }
        }
    }

    private captureVariableMutationSnapshot(entityObject: BaseEntity, fieldName: string): void {
        let cur: BaseEntity | null = entityObject;
        while (cur) {
            const field = cur.GetFieldByName(fieldName);
            if (field) {
                const alreadyCaptured = this._variableMutationSnapshots.some(
                    s => s.entity === cur && s.fieldName.toLowerCase() === fieldName.toLowerCase()
                );
                if (!alreadyCaptured) {
                    this._variableMutationSnapshots.push({
                        entity: cur,
                        fieldName: field.Name,
                        state: field.GetState(),
                    });
                }
            }
            cur = cur.ISAParent;
        }
    }

    private captureVariableStates(): void {
        for (const variable of this._variables) {
            this._variableStatesBeforeAttempt.set(variable, {
                isProcessed: variable.IsProcessed,
                value: variable.ProcessedValue,
            });
        }
    }

    /**
     * After a rollback, puts back the variables and entity fields the failed attempt changed. A value
     * the caller gave a variable before the attempt stays; a value the attempt produced is dropped.
     */
    private revertVariablesAndMutations(): void {
        for (const [variable, before] of this._variableStatesBeforeAttempt) {
            if (before.isProcessed) {
                variable.ProcessedValue = before.value;
            } else {
                variable.Reset();
            }
        }
        this._variableStatesBeforeAttempt.clear();
        for (let i = this._variableMutationSnapshots.length - 1; i >= 0; i--) {
            const snap = this._variableMutationSnapshots[i];
            try {
                const field = snap.entity.GetFieldByName(snap.fieldName);
                field?.RestoreState(snap.state);
            } catch (err) {
                LogError(err);
            }
        }
        this._variableMutationSnapshots = [];
    }

    /** The distinct providers the entities behind `results` save through. */
    private entityProviders(results: TransactionResult[]): object[] {
        const providers = new Set<object>();
        for (const result of results) {
            const provider = result.Transaction.BaseEntity?.ProviderToUse;
            if (provider) {
                providers.add(provider);
            }
        }
        return [...providers];
    }

    private async runWithPreTransactionLocks<T>(body: () => Promise<T>): Promise<T> {
        if (this._preTransactionLockRunners.size === 0) {
            return await body();
        }
        const sortedRunners = Array.from(this._preTransactionLockRunners.entries())
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([, runner]) => runner);
        const invokeNested = (index: number): Promise<T> => {
            if (index >= sortedRunners.length) {
                return body();
            }
            return sortedRunners[index](() => invokeNested(index + 1));
        };
        return await invokeNested(0);
    }

    private async runBeforeSubmitHooks(): Promise<void> {
        // Iterate a snapshot without draining so Submit(true) retries re-run validation hooks (R10-H5).
        for (const hook of [...this._beforeSubmitHooks]) {
            await hook();
        }
    }

    /**
     * Runs any deferred per-item preparation hooks (such as transactional auto-number allocation
     * and SQL regeneration) after {@link BeginGroupTransaction} has opened the group transaction.
     */
    private async preparePendingTransactions(): Promise<void> {
        for (const pending of this._pendingTransactions) {
            if (pending.PrepareBeforeSubmit) {
                await pending.PrepareBeforeSubmit();
            }
        }
    }

    /**
     * Runs every item's {@link TransactionItem.EntityCheckBeforeSubmit}, and when they all pass every
     * item's {@link TransactionItem.CheckBeforeSubmit}, inside the open group transaction.
     * Every check of a kind runs even after one returns `false`, so each rejected item reports its own
     * reason. A check that throws stops here: the error (for example a lost connection or a deadlock during
     * the locked read) usually leaves the transaction unusable, so it goes to `Submit()`'s failure
     * path, which rolls back and fails every item with that error.
     *
     * @returns `true` when every check passed (or no item has one)
     */
    private async evaluateSkippedPendingTransactions(): Promise<{
        activeItems: TransactionItem[];
        skippedItems: TransactionItem[];
    }> {
        const snapshot = [...this._pendingTransactions];
        const skippedSet = new Set<TransactionItem>();
        const skippedItems: TransactionItem[] = [];
        for (const pending of snapshot) {
            if (pending.ShouldExecuteBeforeSubmit && !(await pending.ShouldExecuteBeforeSubmit())) {
                skippedSet.add(pending);
                skippedItems.push(pending);
            }
        }
        if (skippedItems.length === 0) {
            return { activeItems: snapshot, skippedItems: [] };
        }
        return {
            activeItems: snapshot.filter((t) => !skippedSet.has(t)),
            skippedItems,
        };
    }

    private finalizeSkippedPendingTransactions(skippedItems: ReadonlyArray<TransactionItem>): void {
        if (skippedItems.length === 0) {
            return;
        }
        const remainingEntities = new Set<BaseEntity>(this._pendingTransactions.map((t) => t.BaseEntity));
        for (const item of skippedItems) {
            this.invokeCancelOnce(item);
            if (!remainingEntities.has(item.BaseEntity)) {
                this._inTransactionAfterSaveHooks.delete(item.BaseEntity);
                if (item.BaseEntity.TransactionGroup === this) {
                    item.BaseEntity.TransactionGroup = null;
                }
            }
        }
    }

    private async checkPendingTransactions(): Promise<boolean> {
        for (const kind of ['EntityCheckBeforeSubmit', 'CheckBeforeSubmit'] as const) {
            let allPassed = true;
            for (const pending of this._pendingTransactions) {
                const check = pending[kind];
                if (check && !(await check.call(pending))) {
                    allPassed = false;
                }
            }
            if (!allPassed) {
                return false;
            }
        }
        return true;
    }

    /**
     * Fails every item of a group that a pre-submit check rejected before any statement ran. Items
     * whose check failed keep the reason the check recorded; the others are told the group was rolled
     * back because of another item.
     *
     * Each callback is called exactly once: one that throws is logged and the rest still run, so
     * the error never reaches `Submit()`'s outer failure path, which would call them all again.
     */
    private async failRejectedGroup(): Promise<void> {
        const reason = new Error('The transaction group was rolled back because another item in the group failed its pre-submit check.');
        const results = this._pendingTransactions.map((pending) => new TransactionResult(pending, reason, false));
        try {
            for (const result of results) {
                try {
                    await result.Transaction.CallBack(result.Result, false);
                } catch (callbackError) {
                    LogError(callbackError);
                }
            }
            this.notifyTransactionStatus(false, results);
        } finally {
            this._status = 'Failed';
        }
    }

    /**
     * Runs per-item rollback cleanup hooks (such as reverting auto-assigned numbers on entities)
     * when the group transaction rolls back.
     */
    private revertPendingTransactions(extraItems?: ReadonlyArray<TransactionItem>): void {
        const items = new Set<TransactionItem>(this._pendingTransactions);
        if (extraItems) {
            for (const item of extraItems) {
                items.add(item);
            }
        }
        for (const pending of items) {
            try {
                pending.RevertAfterRollback?.();
            } catch (err) {
                LogError(err);
            }
        }
    }

    /**
     * Runs batch cross-entity policy pre-evaluation across all pending items grouped by provider,
     * throwing before `HandleSubmit()` executes SQL if any policy vetoes the batch.
     */
    private async preEvaluateCrossEntityPolicies(): Promise<void> {
        const grouped = new Map<IMetadataProvider, { items: CrossEntityBatchItem[]; user: BaseEntity['ContextCurrentUser'] }>();
        for (const pending of this._pendingTransactions) {
            const entity = pending.BaseEntity;
            if (!entity?.ProviderToUse || !entity.EntityInfo?.Name) {
                continue;
            }
            const mdProvider = entity.ProviderToUse as object as IMetadataProvider;
            let bucket = grouped.get(mdProvider);
            if (!bucket) {
                bucket = { items: [], user: entity.ContextCurrentUser };
                grouped.set(mdProvider, bucket);
            }
            bucket.items.push({
                Entity: entity,
                Operation: pending.OperationType,
            });
        }
        for (const [provider, bucket] of grouped.entries()) {
            const refusal = await CrossEntityPolicyEngine.Instance.PreEvaluateBatch(
                bucket.items,
                provider,
                bucket.user,
                this,
            );
            if (refusal) {
                throw new Error(refusal);
            }
        }
    }

    /**
     * This utility method is to be used by sub-classes to set the values of the variables on the BaseEntity objects before the transaction is executed for variables
     * that are defined as 'Use' type. This is used to pass values from one transaction item to another.
     * @param entityObject 
     * @returns the number of values set on the entity object
     */
    protected SetEntityValuesFromVariables(entityObject: BaseEntity): number {
        let numSet = 0;
        const vars = this.Variables.filter(v => v.EntityObject === entityObject);
        // we have variables that we need to handle for this object. For any variables that have type of 'Use'
        // we need to set those values on the object before we execute the query
        for (const varItem of vars) {
            if (varItem.Type === 'Use') {
                // get the value from the variable that matches the NAME that has Type === 'Define'
                const defineVar = this.Variables.find(v => v.Name.trim().toLowerCase() === varItem.Name.trim().toLowerCase() && v.Type === 'Define');
                if (defineVar) {
                    if (defineVar.IsProcessed) {
                        // found the variable definition, now get the value from that BaseEntity from the variable's source field name
                        const value = defineVar.ProcessedValue;

                        // set the value on the BaseEntity for the current item
                        this.captureVariableMutationSnapshot(entityObject, varItem.FieldName);
                        entityObject.Set(varItem.FieldName, value);
                        numSet++;
                    }
                    else {
                        // the definition of the variable was never processed, so we can't set the value, must throw an exception and blow up the transaction
                        throw new Error(`Variable ${varItem.Name} was never processed, can't continue with transaction`);
                    }
                }
                else {
                    // we can't set the value, must throw an exception and blow up the transaction
                    throw new Error(`Unable to find variable definition for variable ${varItem.Name}, can't continue with transaction`);
                }
            }
        }
        if (numSet > 0) {
            const valResult = new ValidationResult();
            valResult.Success = true;
            EntityLifecyclePolicyEngine.Instance.ValidateLifecycleOnEntity(
                entityObject,
                entityObject.ContextCurrentUser,
                valResult,
            );
            DocumentNumberingEngine.Instance.ValidateAutoNumberFields(entityObject, valResult);
            if (!valResult.Success) {
                throw new Error(valResult.Errors.map((e) => e.Message).join('; '));
            }
            if (entityObject.EnforceSyncValidateOnTransactionVariable) {
                const entityValidation = entityObject.Validate();
                if (!entityValidation.Success) {
                    throw new Error(entityValidation.Errors.map((e) => e.Message).join('; '));
                }
            }
        }
        return numSet;
    }

    /**
     * This utility method is to be used by sub-classes to set the values of the variables on the BaseEntity objects after the transaction is executed for variables
     * @returns the number of variables that had their processed values set from the provided entity object
     */
    protected SetVariableValuesFromEntity(entityObject: BaseEntity, queryResults: any): number {
        let numVarsSet = 0;
        const vars = this.Variables.filter(v => v.EntityObject === entityObject);
        // we have variables that we need to handle for this object. For any variables that have type of 'Define'
        // we need to set those values on the variable object after we execute the query and have the results
        for (const varItem of vars) {
            if (varItem.Type === 'Define') {
                // get the value from the query results
                const value = queryResults[varItem.FieldName];

                // stash the value into the variable object
                varItem.ProcessedValue = value;

                // increment the counter
                numVarsSet++;
            }
        }
        return numVarsSet;
    }
}