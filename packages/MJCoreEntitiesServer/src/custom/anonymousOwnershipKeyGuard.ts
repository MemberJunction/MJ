import { ValidationErrorInfo, ValidationErrorType } from '@memberjunction/core';

/** Minimal transaction variable surface inspected by server guards (compatible with both full `TransactionVariable` and test mocks). */
export interface GuardedTransactionVariable {
    readonly Name?: string;
    readonly EntityObject: object;
    readonly Type: string;
    readonly FieldName: string;
    readonly IsProcessed?: boolean;
}

/** The slice of a transaction group the guard reads: its variables. */
export interface GuardedTransactionGroup {
    Variables: ReadonlyArray<GuardedTransactionVariable>;
}

/**
 * The slice of a BaseEntity the guard reads: whether the row exists yet, who is saving it, its fields, and the
 * transaction group it is saved in (if any).
 */
export interface OwnershipKeyGuardTarget {
    IsSaved: boolean;
    ContextCurrentUser?: { IsMagicLinkAnonymous?: boolean } | null;
    GetFieldByName(name: string): { Dirty: boolean } | null | undefined;
    TransactionGroup?: GuardedTransactionGroup | null;
}

/**
 * Minimal IS-A traversal shape used by {@link FindTransactionVariableFieldInISAChain} and
 * {@link IsSetByTransactionVariableInISAChain} so every layer of an IS-A hierarchy sees
 * `'Use'` variables attached to its parent, root, or child entity instance.
 */
export interface ISAChainTransactionTarget {
    readonly TransactionGroup?: GuardedTransactionGroup | null;
    readonly ISAParent?: ISAChainTransactionTarget | null;
    readonly ISAChild?: ISAChainTransactionTarget | null;
    readonly RootEntity?: ISAChainTransactionTarget | null;
}

function collectISAChainNodes(target: ISAChainTransactionTarget): ISAChainTransactionTarget[] {
    const nodes: ISAChainTransactionTarget[] = [];
    const visited = new Set<ISAChainTransactionTarget>();
    const enqueue = (node: ISAChainTransactionTarget | null | undefined): void => {
        if (!node || visited.has(node)) {
            return;
        }
        visited.add(node);
        nodes.push(node);
    };

    enqueue(target);
    let parent = target.ISAParent;
    while (parent && !visited.has(parent)) {
        enqueue(parent);
        parent = parent.ISAParent;
    }
    enqueue(target.RootEntity);
    let child = target.ISAChild;
    while (child && !visited.has(child)) {
        enqueue(child);
        child = child.ISAChild;
    }
    return nodes;
}

/**
 * Returns the first field name in `fieldNames` targeted by a `'Use'` `TransactionVariable`
 * on `target` or any ancestor/descendant in its IS-A chain, or `null` if none match.
 */
export function FindTransactionVariableFieldInISAChain(
    target: ISAChainTransactionTarget,
    fieldNames: readonly string[],
): string | null {
    const nodes = collectISAChainNodes(target);
    for (const node of nodes) {
        for (const fieldName of fieldNames) {
            if (IsSetByTransactionVariable(node, [fieldName])) {
                return fieldName;
            }
        }
    }
    return null;
}

/**
 * Whether any `'Use'` `TransactionVariable` targets one of `fieldNames` on `target` or any
 * ancestor/descendant in its IS-A chain.
 */
export function IsSetByTransactionVariableInISAChain(
    target: ISAChainTransactionTarget,
    fieldNames: readonly string[],
): boolean {
    return FindTransactionVariableFieldInISAChain(target, fieldNames) !== null;
}

/**
 * Whether a `'Use'` transaction variable will set one of `fieldNames` on `target` (case-insensitive). Such a variable
 * sets its field at `Submit()`, after `Validate()` has passed, so a check that reads `Dirty` never sees the value
 * that is written. `ExecuteTransactionGroup` registers every variable before any item is saved, which is what lets a
 * `Validate()` see them. The same rule guards `MJ: Conversation Details` (`fieldSetByTransactionVariable`).
 */
export function IsSetByTransactionVariable(target: Pick<OwnershipKeyGuardTarget, 'TransactionGroup'>, fieldNames: readonly string[]): boolean {
    const wanted = fieldNames.map((n) => n.toLowerCase());
    return !!target.TransactionGroup?.Variables.some(
        (v) => v.EntityObject === target && v.Type === 'Use' && wanted.includes(v.FieldName.trim().toLowerCase()),
    );
}

/**
 * Returns every `'Use'` {@link GuardedTransactionVariable} attached to `target`.
 */
export function GetUseTransactionVariables(
    target: Pick<OwnershipKeyGuardTarget, 'TransactionGroup'>,
): ReadonlyArray<GuardedTransactionVariable> {
    return (target.TransactionGroup?.Variables ?? []).filter(
        (v) => v.EntityObject === target && v.Type === 'Use',
    );
}

/**
 * Returns every `'Use'` {@link GuardedTransactionVariable} attached to `target` whose `FieldName` is not a `__mj*` system column.
 */
export function GetNonSystemUseTransactionVariables(
    target: Pick<OwnershipKeyGuardTarget, 'TransactionGroup'>,
): ReadonlyArray<GuardedTransactionVariable> {
    return GetUseTransactionVariables(target).filter(
        (v) => !v.FieldName.trim().toLowerCase().startsWith('__mj'),
    );
}

/**
 * Finds the matching `'Define'` variable for `useVar` inside `target.TransactionGroup?.Variables`, if present.
 */
export function FindDefineTransactionVariable(
    target: Pick<OwnershipKeyGuardTarget, 'TransactionGroup'>,
    useVar: GuardedTransactionVariable,
): GuardedTransactionVariable | undefined {
    const varNameLower = useVar.Name?.trim().toLowerCase();
    if (!varNameLower) {
        return undefined;
    }
    return target.TransactionGroup?.Variables.find(
        (v) => v.Type === 'Define' && v.Name?.trim().toLowerCase() === varNameLower,
    );
}

/**
 * True when `fieldName` on `target` has a `'Use'` transaction variable whose `'Define'` source
 * has not yet been processed (pre-`Submit()` save/validate phase). Once `TransactionGroupBase.SetEntityValuesFromVariables`
 * processes the `'Define'` variable (`IsProcessed === true`), returns `false`.
 */
export function IsUnresolvedUseTransactionVariable(
    target: Pick<OwnershipKeyGuardTarget, 'TransactionGroup'>,
    fieldName: string,
): boolean {
    const wanted = fieldName.trim().toLowerCase();
    const useVar = GetUseTransactionVariables(target).find(
        (v) => v.FieldName.trim().toLowerCase() === wanted,
    );
    if (!useVar) {
        return false;
    }
    const defineVar = FindDefineTransactionVariable(target, useVar);
    return !defineVar || defineVar.IsProcessed !== true;
}

/**
 * True when ANY `'Use'` variable for `target` (optionally restricted to `fieldNames`) has a processed
 * matching `'Define'` variable (`IsProcessed === true`), indicating post-variable resolution sync `Validate()`.
 */
export function HasResolvedUseTransactionVariable(
    target: Pick<OwnershipKeyGuardTarget, 'TransactionGroup'>,
    fieldNames?: readonly string[],
): boolean {
    const wanted = fieldNames ? new Set(fieldNames.map((n) => n.trim().toLowerCase())) : null;
    for (const useVar of GetUseTransactionVariables(target)) {
        if (wanted && !wanted.has(useVar.FieldName.trim().toLowerCase())) {
            continue;
        }
        const defineVar = FindDefineTransactionVariable(target, useVar);
        if (defineVar?.IsProcessed === true) {
            return true;
        }
    }
    return false;
}

/**
 * Refuses an anonymous visitor changing an anonymous-session ownership key on an EXISTING row (#4931).
 *
 * An anonymous visitor's realtime session is owned through `AIAgentSession.ConversationID` →
 * `Conversation.ExternalID` (see `AuthorizeSessionAccess` in `@memberjunction/server`). Every anonymous
 * visitor shares one Anonymous user, so under a role whose row-level security filters by `UserID` (the
 * stock `UI` role) one visitor can load another visitor's row and would otherwise rewrite either key to
 * its own identity and pass the ownership gate. The key is set once, when the row is created — by
 * `SessionManager` for a server-created session and its conversation, and by the web widget for the
 * conversation it creates — so an insert is allowed and only a change to a saved row is refused.
 * Named callers are unaffected.
 *
 * @returns a refusal to push into the entity's validation result, or null when the save may proceed.
 */
export function CheckAnonymousOwnershipKeyChange(target: OwnershipKeyGuardTarget, fieldName: string): ValidationErrorInfo | null {
    if (!target.IsSaved || !target.ContextCurrentUser?.IsMagicLinkAnonymous) {
        return null;
    }
    // `ID` too: a variable that sets it re-points the update at another row, which then takes this row's key.
    if (!target.GetFieldByName(fieldName)?.Dirty && !IsSetByTransactionVariable(target, [fieldName, 'ID'])) {
        return null;
    }
    return new ValidationErrorInfo(
        fieldName,
        `${fieldName} identifies who owns an anonymous realtime session and cannot be changed by an anonymous visitor.`,
        null,
        ValidationErrorType.Failure,
    );
}
