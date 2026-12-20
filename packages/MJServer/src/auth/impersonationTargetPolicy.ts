import {
    LogError,
    type IMetadataProvider,
    type ImpersonationScopeMode,
    type UserInfo,
} from '@memberjunction/core';
import { MJGlobal, NormalizeUUID } from '@memberjunction/global';

/** Bounded timeout for host-registered impersonation policy callbacks (prevents login/list DoS). */
export const IMPERSONATION_POLICY_TIMEOUT_MS = 10_000; // 10s ceiling bounding async host policy hooks

async function withPolicyTimeout<T>(label: string, fn: () => Promise<T>, timeoutMs: number = IMPERSONATION_POLICY_TIMEOUT_MS): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            fn(),
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error(`Impersonation target policy ${label} timed out after ${timeoutMs}ms`)), timeoutMs);
            }),
        ]);
    } finally {
        if (timer !== undefined) {
            clearTimeout(timer);
        }
    }
}

/** Authenticated operator attempting to list or impersonate targets. */
export interface ImpersonationPolicyActor {
    readonly ID: string;
    readonly Email?: string | null;
    readonly Name?: string | null;
    readonly Type?: string | null;
    readonly RoleNames: readonly string[];
    readonly User: UserInfo;
}

/** Layer-3-eligible target user evaluated by a host impersonation policy. */
export interface ImpersonationPolicyTarget {
    readonly ID: string;
    readonly Email?: string | null;
    readonly Name?: string | null;
    readonly Type?: string | null;
    readonly RoleNames: readonly string[];
    readonly RoleIDs: ReadonlySet<string>;
}

/** Server-side metadata and privileged identity context supplied to policy hooks. */
export interface ImpersonationPolicyContext {
    readonly Provider: IMetadataProvider;
    readonly PrivilegedUser: UserInfo;
}

/**
 * Result of resolving the active {@link BaseImpersonationTargetPolicy} from `ClassFactory`.
 */
export interface ResolvedImpersonationTargetPolicy {
    readonly policy: BaseImpersonationTargetPolicy;
    readonly isCustomPolicy: boolean;
}

/**
 * Abstract base class for host-registered server-side impersonation target eligibility policies
 * (multi-tenant / delegated-admin isolation).
 *
 * Register a subclass with `@RegisterClass(BaseImpersonationTargetPolicy)` to narrow which
 * targets a given operator may list and impersonate, and optionally tighten `scopeMode` per
 * operator (e.g., `'targetWithinActor'` for tenant admins while keeping `'target'` for platform staff).
 *
 * Security invariants:
 * - Consulted STRICTLY AFTER MJ's built-in Layer 3 eligibility checks — can ONLY narrow, never widen.
 * - Any exception thrown by `FilterCandidates`, `CanImpersonate`, or `ResolveScopeMode` fails CLOSED.
 * - `ResolveScopeMode` may tighten `'target'` → `'targetWithinActor'`, never weaken
 *   `'targetWithinActor'` → `'target'`.
 */
export abstract class BaseImpersonationTargetPolicy {
    /**
     * Optional batch filter invoked by `MJListImpersonatableUsers` after Layer 3 filtering.
     * Override to perform a single batched tenant-membership query instead of per-target checks.
     * Even when overridden, returned targets are intersected with the input `candidates` by UUID
     * so a policy can never inject ineligible users.
     */
    public async FilterCandidates(
        actor: ImpersonationPolicyActor,
        candidates: ReadonlyArray<ImpersonationPolicyTarget>,
        context: ImpersonationPolicyContext
    ): Promise<ReadonlyArray<ImpersonationPolicyTarget>> {
        const allowed: ImpersonationPolicyTarget[] = [];
        for (const target of candidates) {
            if (await this.CanImpersonate(actor, target, context)) {
                allowed.push(target);
            }
        }
        return allowed;
    }

    /**
     * Per-target authorization check invoked by `MJStartUserImpersonation` and on incoming
     * impersonated requests (when a custom policy is registered) strictly after Layer 3 checks.
     */
    public abstract CanImpersonate(
        actor: ImpersonationPolicyActor,
        target: ImpersonationPolicyTarget,
        context: ImpersonationPolicyContext
    ): Promise<boolean>;

    /**
     * Optional per-operator scope-ceiling override. May tighten `'target'` to
     * `'targetWithinActor'`; cannot weaken a configured `'targetWithinActor'`.
     */
    public async ResolveScopeMode(
        _actor: ImpersonationPolicyActor,
        _target: ImpersonationPolicyTarget,
        configuredScopeMode: ImpersonationScopeMode,
        _context: ImpersonationPolicyContext
    ): Promise<ImpersonationScopeMode> {
        return configuredScopeMode;
    }
}

/**
 * Built-in default policy used when no host subclass is registered via `ClassFactory`.
 * Preserves MJ's default single-tenant behavior unchanged (allows all Layer-3-eligible targets
 * and keeps the configured `scopeMode`).
 */
export class DefaultImpersonationTargetPolicy extends BaseImpersonationTargetPolicy {
    public override async FilterCandidates(
        _actor: ImpersonationPolicyActor,
        candidates: ReadonlyArray<ImpersonationPolicyTarget>,
        _context: ImpersonationPolicyContext
    ): Promise<ReadonlyArray<ImpersonationPolicyTarget>> {
        return candidates;
    }

    public override async CanImpersonate(
        _actor: ImpersonationPolicyActor,
        _target: ImpersonationPolicyTarget,
        _context: ImpersonationPolicyContext
    ): Promise<boolean> {
        return true;
    }
}

/**
 * Builds an immutable {@link ImpersonationPolicyActor} snapshot from a server-side `UserInfo`.
 */
export function BuildImpersonationPolicyActor(actorUser: UserInfo): ImpersonationPolicyActor {
    const roleNames = (actorUser.UserRoles ?? [])
        .map((ur) => (ur.Role ?? '').trim())
        .filter(Boolean)
        .sort((a, b) => a.localeCompare(b));
    return {
        ID: actorUser.ID,
        Email: actorUser.Email ?? null,
        Name: actorUser.Name ?? null,
        Type: actorUser.Type ?? null,
        RoleNames: roleNames,
        User: actorUser,
    };
}

/**
 * Resolves the highest-priority host-registered {@link BaseImpersonationTargetPolicy} from
 * `ClassFactory`, falling back to {@link DefaultImpersonationTargetPolicy} when none is registered.
 * Fails closed by throwing if a registered policy class fails to instantiate.
 */
export function ResolveImpersonationTargetPolicy(): ResolvedImpersonationTargetPolicy {
    const registrations = MJGlobal.Instance.ClassFactory.GetAllRegistrations(
        BaseImpersonationTargetPolicy
    );
    const customRegs = registrations.filter(
        (reg) => reg.SubClass !== DefaultImpersonationTargetPolicy
    );
    if (customRegs.length === 0) {
        return {
            policy: new DefaultImpersonationTargetPolicy(),
            isCustomPolicy: false,
        };
    }

    // Pick highest priority registration (matches ClassFactory.CreateInstance precedence).
    const sorted = [...customRegs].sort((a, b) => (b.Priority ?? 0) - (a.Priority ?? 0));
    const chosen = sorted[0];
    const SubClass = chosen.SubClass as new () => BaseImpersonationTargetPolicy;
    const instance = new SubClass();
    return {
        policy: instance,
        isCustomPolicy: true,
    };
}

/**
 * Invokes `policy.FilterCandidates` and strictly intersects the returned items with the
 * Layer-3-eligible `candidates` array so a custom policy can NEVER widen or inject targets.
 */
export async function FilterImpersonationCandidatesByPolicy(
    policy: BaseImpersonationTargetPolicy,
    actor: ImpersonationPolicyActor,
    candidates: ReadonlyArray<ImpersonationPolicyTarget>,
    context: ImpersonationPolicyContext
): Promise<ImpersonationPolicyTarget[]> {
    if (candidates.length === 0) {
        return [];
    }
    const inputById = new Map<string, ImpersonationPolicyTarget>();
    for (const candidate of candidates) {
        inputById.set(NormalizeUUID(candidate.ID), candidate);
    }

    const filtered = await withPolicyTimeout('FilterCandidates', () =>
        policy.FilterCandidates(actor, candidates, context)
    );
    if (!Array.isArray(filtered)) {
        throw new Error('Impersonation target policy FilterCandidates must return an array.');
    }

    const result: ImpersonationPolicyTarget[] = [];
    const seen = new Set<string>();
    for (const item of filtered) {
        if (!item || typeof item.ID !== 'string') {
            continue;
        }
        const key = NormalizeUUID(item.ID);
        const authoritative = inputById.get(key);
        if (authoritative && !seen.has(key)) {
            seen.add(key);
            result.push(authoritative);
        }
    }
    return result;
}

/**
 * Invokes `policy.CanImpersonate` failing CLOSED (`allowed: false`) if the policy returns
 * anything other than strict boolean `true` or throws an error.
 */
export async function EvaluateImpersonationTargetPolicy(
    policy: BaseImpersonationTargetPolicy,
    actor: ImpersonationPolicyActor,
    target: ImpersonationPolicyTarget,
    context: ImpersonationPolicyContext
): Promise<{ readonly allowed: boolean; readonly error: boolean; readonly reason: string }> {
    try {
        const decision = await withPolicyTimeout('CanImpersonate', () =>
            policy.CanImpersonate(actor, target, context)
        );
        if (decision === true) {
            return { allowed: true, error: false, reason: 'Allowed by impersonation target policy.' };
        }
        return {
            allowed: false,
            error: false,
            reason: 'Target user is not eligible for impersonation under the configured target policy.',
        };
    } catch (err) {
        LogError(
            `Impersonation target policy CanImpersonate failed closed: ${err instanceof Error ? err.message : String(err)}`
        );
        return {
            allowed: false,
            error: true,
            reason: 'Target eligibility policy evaluation failed.',
        };
    }
}

/**
 * Resolves the effective `ImpersonationScopeMode` for a session.
 * - If `configuredScopeMode === 'targetWithinActor'`, always returns `'targetWithinActor'`
 *   (a policy can NEVER weaken server-wide bounding).
 * - If a policy throws or returns an invalid value, fails CLOSED to `'targetWithinActor'`.
 */
export async function ResolveImpersonationScopeModeByPolicy(
    policy: BaseImpersonationTargetPolicy,
    actor: ImpersonationPolicyActor,
    target: ImpersonationPolicyTarget,
    configuredScopeMode: ImpersonationScopeMode,
    context: ImpersonationPolicyContext
): Promise<ImpersonationScopeMode> {
    if (configuredScopeMode === 'targetWithinActor') {
        return 'targetWithinActor';
    }
    try {
        const decision = await withPolicyTimeout('ResolveScopeMode', () =>
            policy.ResolveScopeMode(actor, target, configuredScopeMode, context)
        );
        if (decision === 'target' || decision === 'targetWithinActor') {
            return decision;
        }
        LogError(
            `Impersonation target policy ResolveScopeMode returned invalid value '${String(decision)}' — failing closed to 'targetWithinActor'.`
        );
        return 'targetWithinActor';
    } catch (err) {
        LogError(
            `Impersonation target policy ResolveScopeMode failed closed to 'targetWithinActor': ${err instanceof Error ? err.message : String(err)}`
        );
        return 'targetWithinActor';
    }
}
