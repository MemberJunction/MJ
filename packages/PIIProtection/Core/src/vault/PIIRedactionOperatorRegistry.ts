/**
 * Extensible redaction operator plugin model (`IPIIRedactionOperator` & `PIIRedactionOperatorRegistry`).
 *
 * Serves as the L0 foundation for MemberJunction's `MJ: Redaction Modes` plugin architecture,
 * allowing custom redaction/anonymization modes to plug in without forking the engine.
 */

import type { PIIEntityType, PIIOperatorConfig, PIISpan } from '../types.js';
import { CreateBuiltInOperators } from './Operators.js';
import type { PIIVault } from './PIIVault.js';

/** Context passed to an `IPIIRedactionOperator` when transforming a detected span. */
export interface PIIOperatorApplyContext {
    OriginalValue: string;
    EntityType: PIIEntityType;
    Span: PIISpan;
    Config: PIIOperatorConfig;
    Vault?: PIIVault;
}

/** Contract implemented by all built-in and custom redaction/anonymization operators. */
export interface IPIIRedactionOperator {
    readonly Name: string;
    readonly IsReversible: boolean;
    readonly Description?: string;

    /** Transforms one detected PII span into its replacement string. */
    Apply(context: PIIOperatorApplyContext): string;
}

/**
 * Case-insensitive registry of redaction/anonymization operators.
 */
export class PIIRedactionOperatorRegistry {
    private readonly operators = new Map<string, IPIIRedactionOperator>();

    /** Registers (or overrides) an operator under its normalized lowercase name. */
    public Register(operator: IPIIRedactionOperator): void {
        const key = this.normalizeName(operator.Name);
        if (key.length === 0) {
            throw new Error('PII redaction operator Name must be a non-empty string.');
        }
        this.operators.set(key, operator);
    }

    /** Removes a registered operator by name; returns `true` if one existed. */
    public Unregister(name: string): boolean {
        return this.operators.delete(this.normalizeName(name));
    }

    /** Looks up a registered operator by name (case-insensitive). */
    public Get(name: string): IPIIRedactionOperator | undefined {
        return this.operators.get(this.normalizeName(name));
    }

    /** Returns `true` when an operator with the given name is registered. */
    public Has(name: string): boolean {
        return this.operators.has(this.normalizeName(name));
    }

    /** Returns all registered operators in registration order. */
    public List(): IPIIRedactionOperator[] {
        return Array.from(this.operators.values());
    }

    /** Resolves an operator by name (case-insensitive) or throws a descriptive error. */
    public Resolve(typeOrName: string): IPIIRedactionOperator {
        const operator = this.Get(typeOrName);
        if (!operator) {
            const available = this.List()
                .map((op) => op.Name)
                .join(', ');
            throw new Error(
                `Unknown PII redaction operator '${typeOrName}'. Registered operators: [${available}].`
            );
        }
        return operator;
    }

    /** Creates an independent shallow copy of this registry. */
    public Clone(): PIIRedactionOperatorRegistry {
        const copy = new PIIRedactionOperatorRegistry();
        for (const operator of this.operators.values()) {
            copy.Register(operator);
        }
        return copy;
    }

    /** Creates a new registry pre-populated with all 5 built-in operators (`redact`, `mask`, `hash`, `replace`, `pseudonymize`). */
    public static CreateDefault(): PIIRedactionOperatorRegistry {
        const registry = new PIIRedactionOperatorRegistry();
        for (const op of CreateBuiltInOperators()) {
            registry.Register(op);
        }
        return registry;
    }

    private normalizeName(name: string): string {
        return name.trim().toLowerCase();
    }
}
