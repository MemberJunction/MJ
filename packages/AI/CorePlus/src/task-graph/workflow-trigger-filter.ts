/** A successful parse supplies the only expression that may be embedded in ActionFilter.Code. */
export type TriggerFilterValidation = { Valid: true; Expression: string } | { Valid: false; Message: string };

const invalidFilter = 'Unsafe or invalid trigger filter. Use DidFieldChange("Status"), DidFieldChangeToValue("Status", "Approved") ' +
    'or compare OldValues and NewValues fields. Combine conditions with &&, || and !.';

// Sticky matching and the full-input check reject gaps, comments, and unparsed suffixes.
// Strings support escaped quotes and backslashes. No templates or executable interpolation.
const tokens = /\s+|[A-Za-z_$][\w$]*|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|'(?:[^'\\\x00-\x1f]|\\['"\\])*'|"(?:[^"\\\x00-\x1f]|\\['"\\])*"|===?|!==?|[<>]=?|&&|\|\||[!.,()]/gy;
const forbiddenFields = new Set([
    'process', 'globalthis', 'window', 'global', 'constructor', '__proto__', 'prototype',
    'function', 'eval', 'import', 'require', 'actionfiltercontext',
]);
const comparisons = new Set(['==', '===', '!=', '!==', '<', '<=', '>', '>=']);

function fieldName(name: string): string {
    if (!/^[A-Za-z_$][\w$ ]*$/.test(name) || forbiddenFields.has(name.trim().toLowerCase())) throw new Error(invalidFilter);
    return name;
}

function stringValue(token: string): string {
    if (!token.startsWith('"') && !token.startsWith("'")) throw new Error(invalidFilter);
    return token.slice(1, -1).replace(/\\(['"\\])/g, '$1');
}

/** Recognize only the workflow predicate grammar and emit each accepted production.
 * Never compile the input or splice unparsed source into the generated predicate. */
class TriggerFilterParser {
    private index = 0;

    public constructor(private readonly parts: string[]) {}

    public Parse(): string {
        const result = this.expression();
        if (this.index !== this.parts.length) throw new Error(invalidFilter);
        return result;
    }

    private next(): string {
        if (this.index >= this.parts.length) throw new Error(invalidFilter);
        return this.parts[this.index++];
    }

    private take(expected: string): boolean {
        if (this.parts[this.index] !== expected) return false;
        this.index++;
        return true;
    }

    private requireToken(expected: string): void {
        if (!this.take(expected)) throw new Error(invalidFilter);
    }

    private expression(): string {
        let result = this.predicate();
        while (this.take('&&') || this.take('||')) {
            result += ' ' + this.parts[this.index - 1] + ' ' + this.predicate();
        }
        return result;
    }

    private predicate(): string {
        if (this.take('!')) return '!' + this.predicate();
        if (this.take('(')) {
            const inner = this.expression();
            this.requireToken(')');
            return '(' + inner + ')';
        }
        if (this.take('DidFieldChange')) return this.change(false);
        if (this.take('DidFieldChangeToValue')) return this.change(true);
        const left = this.operand();
        const operator = this.parts[this.index];
        if (!comparisons.has(operator)) {
            if (left === 'true' || left === 'false') return left;
            throw new Error(invalidFilter);
        }
        this.index++;
        return left + ' ' + operator + ' ' + this.operand();
    }

    private change(withValue: boolean): string {
        this.requireToken('(');
        const field = JSON.stringify(fieldName(stringValue(this.next())));
        let call = 'DidFieldChange(' + field;
        if (withValue) {
            this.requireToken(',');
            call = 'DidFieldChangeToValue(' + field + ', ' + this.literal();
        }
        this.requireToken(')');
        return call + ')';
    }

    private operand(): string {
        if (this.take('OldValues') || this.take('NewValues')) {
            const bag = this.parts[this.index - 1];
            this.requireToken('.');
            return bag + '.' + fieldName(this.next());
        }
        return this.literal();
    }

    private literal(): string {
        const token = this.next();
        if (token === 'true' || token === 'false' || token === 'null') return token;
        if (Number.isFinite(Number(token))) return JSON.stringify(Number(token));
        return JSON.stringify(stringValue(token));
    }
}

/** Blank filters mean no predicate. All other inputs must parse in full, including in CSP-restricted clients. */
export function ValidateSafeTriggerFilter(filter?: string): TriggerFilterValidation {
    if (filter === undefined || (typeof filter === 'string' && !filter.trim())) return { Valid: true, Expression: '' };
    if (typeof filter !== 'string') return { Valid: false, Message: invalidFilter };
    try {
        const parts = filter.match(tokens);
        if (parts?.join('') === filter) {
            const parser = new TriggerFilterParser(parts.filter(part => part.trim()));
            return { Valid: true, Expression: parser.Parse() };
        }
    } catch {
        // Treat every parsing failure, including excessive nesting, as an invalid filter.
    }
    return { Valid: false, Message: invalidFilter };
}
