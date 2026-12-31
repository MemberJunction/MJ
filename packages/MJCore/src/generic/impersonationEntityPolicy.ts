import { BaseSingleton } from '@memberjunction/global';
import type { EntityInfo } from './entityInfo';
import type { UserInfo } from './securityInfo';

/** The server's impersonation rules, as core needs them. */
export interface ImpersonationEntityRules {
    /** Whether `user` is being impersonated in the current request, also when their object is not stamped with it. */
    IsImpersonated(user: UserInfo): boolean;
    /** Whether an impersonation session may not read `entity`. The answer must not depend on the user or the request. */
    IsForbiddenEntity(entity: EntityInfo): boolean;
}

/**
 * Lets core code ask which entities an impersonation session may not read. The server owns the rules
 * and registers them here at startup. With none registered, every entity is off limits to a user
 * stamped with an impersonation context.
 */
export class ImpersonationEntityPolicy extends BaseSingleton<ImpersonationEntityPolicy> {
    private rules: ImpersonationEntityRules | null = null;

    protected constructor() {
        super();
    }

    public static get Instance(): ImpersonationEntityPolicy {
        return super.getInstance<ImpersonationEntityPolicy>();
    }

    /** Sets the rules, replacing any earlier ones. */
    public Register(rules: ImpersonationEntityRules): void {
        this.rules = rules;
    }

    /** Removes the rules. */
    public Clear(): void {
        this.rules = null;
    }

    /** True when `user` is being impersonated in the current request. */
    public IsImpersonated(user: UserInfo): boolean {
        return !!user.ImpersonationContext || (this.rules?.IsImpersonated(user) ?? false);
    }

    /** True when `user` is being impersonated and the session may not read `entity`. */
    public IsForbidden(entity: EntityInfo, user: UserInfo): boolean {
        return this.IsImpersonated(user) && (this.rules === null || this.rules.IsForbiddenEntity(entity));
    }
}
