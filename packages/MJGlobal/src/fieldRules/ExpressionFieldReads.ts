import type {
    ArrayExpression,
    ArrowFunctionExpression,
    BinaryExpression,
    CallExpression,
    ChainExpression,
    ConditionalExpression,
    Expression,
    Identifier,
    Literal,
    LogicalExpression,
    MemberExpression,
    Node,
    ObjectExpression,
    Property,
    TemplateLiteral,
    UnaryExpression,
} from 'acorn';
import { PASS_THROUGH_FORMULA_HELPERS } from './SafeFormulaHelpers';

/** The name a transform expression sees the whole record under. */
const RECORD_IDENTIFIER = 'fields';

/**
 * The record fields a parsed transform expression reads by name, each once, in the order they appear.
 *
 * It walks the tree the evaluator runs, so spacing, comments, parentheses, quoting and string escapes are
 * already resolved, and text inside a string literal is never mistaken for code.
 *
 * A record reached indirectly has no name to report: `Object.values(fields)`, or a callback parameter
 * bound to it as in `[fields].map(f => f.x)`.
 */
export function CollectFieldReads(root: Expression): string[] {
    const names = new Set<string>();
    visit(root, false, names);
    return [...names];
}

/** `shadowed` is true inside an arrow function whose own parameter is called `fields`. */
function visit(node: Node, shadowed: boolean, names: Set<string>): void {
    if (node.type === 'MemberExpression') {
        const member = node as MemberExpression;
        if (mayBeRecord(member.object, shadowed)) names.add(propertyName(member));
    }
    const shadowsBelow = shadowed || (node.type === 'ArrowFunctionExpression' && bindsRecordName(node as ArrowFunctionExpression));
    for (const child of childrenOf(node)) visit(child, shadowsBelow, names);
}

/** The sub-expressions of every node type the transform allowlist accepts. A leaf has none. */
function childrenOf(node: Node): Node[] {
    switch (node.type) {
        case 'MemberExpression':
            return [(node as MemberExpression).object];
        case 'CallExpression':
            return childrenOfCall(node as CallExpression);
        case 'ArrowFunctionExpression':
            return [(node as ArrowFunctionExpression).body];
        case 'ChainExpression':
            return [(node as ChainExpression).expression];
        case 'UnaryExpression':
            return [(node as UnaryExpression).argument];
        case 'BinaryExpression':
        case 'LogicalExpression': {
            const { left, right } = node as BinaryExpression | LogicalExpression;
            return [left, right];
        }
        case 'ConditionalExpression': {
            const { test, consequent, alternate } = node as ConditionalExpression;
            return [test, consequent, alternate];
        }
        case 'TemplateLiteral':
            return (node as TemplateLiteral).expressions;
        case 'ArrayExpression':
            return (node as ArrayExpression).elements.filter(element => element !== null);
        case 'ObjectExpression':
            return (node as ObjectExpression).properties.map(property => (property as Property).value);
        default:
            return [];
    }
}

/** A called member is a method, not a field, so only its receiver is visited: `fields.a.trim()` reads `a`. */
function childrenOfCall(call: CallExpression): Node[] {
    const receiver = call.callee.type === 'MemberExpression' ? [(call.callee as MemberExpression).object] : [];
    return [...receiver, ...call.arguments];
}

/**
 * Whether an expression can evaluate to the record itself: `fields`, `fields ?? {}`, `x ? fields : y`,
 * `COALESCE(x, fields)`. Not `fields && x`: the record is always truthy, so that is always `x`.
 */
function mayBeRecord(node: Node, shadowed: boolean): boolean {
    switch (node.type) {
        case 'Identifier':
            return !shadowed && (node as Identifier).name === RECORD_IDENTIFIER;
        case 'ChainExpression':
            return mayBeRecord((node as ChainExpression).expression, shadowed);
        case 'LogicalExpression': {
            const { operator, left, right } = node as LogicalExpression;
            return (operator !== '&&' && mayBeRecord(left, shadowed)) || mayBeRecord(right, shadowed);
        }
        case 'ConditionalExpression': {
            const { consequent, alternate } = node as ConditionalExpression;
            return mayBeRecord(consequent, shadowed) || mayBeRecord(alternate, shadowed);
        }
        case 'CallExpression':
            return returnableArguments(node as CallExpression).some(argument => mayBeRecord(argument, shadowed));
        default:
            return false;
    }
}

/** The arguments a call can hand back as its own result. A method never returns the record it is passed. */
function returnableArguments(call: CallExpression): readonly Node[] {
    if (call.callee.type !== 'Identifier') return [];
    return PASS_THROUGH_FORMULA_HELPERS.get((call.callee as Identifier).name)?.(call.arguments) ?? [];
}

function bindsRecordName(arrow: ArrowFunctionExpression): boolean {
    return arrow.params.some(param => param.type === 'Identifier' && (param as Identifier).name === RECORD_IDENTIFIER);
}

/** The key the evaluator looks up. The allowlist admits a computed key only when it is a string or number literal. */
function propertyName(member: MemberExpression): string {
    return member.computed ? String((member.property as Literal).value) : (member.property as Identifier).name;
}
