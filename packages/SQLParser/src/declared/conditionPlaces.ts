import type { DatabasePlatform } from '@memberjunction/sql-dialect';
import { RefuseOn, type BinaryExpr, type CallExpr, type Expr, type QueryExpr, type SelectTree } from './expressionTree.js';

const CONDITION_OPERATORS = new Set([
    'AND', 'OR', 'IS', 'IS NOT', '=', '<>', '!=', '<', '>', '<=', '>=', 'IN', 'NOT IN', 'BETWEEN', 'NOT BETWEEN',
]);
const CONDITION_FUNCTIONS = new Set(['EXISTS', 'NOT']);

function isCondition(expr: Expr): boolean {
    switch (expr.Kind) {
        case 'binary': return CONDITION_OPERATORS.has(expr.Operator);
        case 'unary': return expr.Operator === 'NOT' || expr.Operator === 'NOT EXISTS';
        case 'call': return expr.Known !== null && CONDITION_FUNCTIONS.has(expr.Known);
        default: return false;
    }
}

/**
 * Refuses a tree that would need a Boolean value on `target`, a platform that has none: a condition
 * where a value stands, as in `SELECT Qty > 0`, or a value where a condition stands, as in
 * `CASE WHEN IsActive THEN …`. Run it on a tree that `PortabilityCheck` has accepted.
 */
export function CheckConditionPlaces(tree: Expr, target: DatabasePlatform): void {
    const values = (exprs: readonly Expr[]): void => exprs.forEach(value);
    const conditions = (exprs: ReadonlyArray<Expr | null>): void => exprs.forEach(expr => expr && condition(expr));

    function value(expr: Expr): void {
        if (isCondition(expr)) RefuseOn(target, 'a condition used as a value');
        parts(expr);
    }

    function condition(expr: Expr): void {
        if (!isCondition(expr)) RefuseOn(target, 'a value used as a condition');
        parts(expr);
    }

    function parts(expr: Expr): void {
        switch (expr.Kind) {
            case 'literal':
            case 'keyword':
            // A derived table's column is checked where the subquery selects it.
            case 'column': return;
            case 'unary': return expr.Operator === 'NOT' ? condition(expr.Operand) : expr.Operator === 'NOT EXISTS' ? parts(expr.Operand) : value(expr.Operand);
            case 'binary': return binary(expr);
            case 'call': return call(expr);
            case 'case':
                if (expr.Subject) values([expr.Subject, ...expr.Branches.map(branch => branch.When)]);
                else conditions(expr.Branches.map(branch => branch.When));
                return values([...expr.Branches.map(branch => branch.Then), ...(expr.Else ? [expr.Else] : [])]);
            case 'cast': return value(expr.Operand);
            case 'list': return values(expr.Items);
            case 'query': return query(expr);
        }
    }

    function binary(expr: BinaryExpr): void {
        if (expr.Operator === 'AND' || expr.Operator === 'OR') return conditions([expr.Left, expr.Right]);
        value(expr.Left);
        // The list of IN and BETWEEN holds values.
        value(expr.Right);
    }

    function call(expr: CallExpr): void {
        if (expr.Args === '*') return;
        if (expr.Known === 'NOT') return conditions(expr.Args);
        if (expr.Known === 'EXISTS') return expr.Args.forEach(parts);
        values(expr.Args);
    }

    function query(expr: QueryExpr): void {
        expr.Branches.forEach(branch => select(branch.Select));
    }

    function select(tree: SelectTree): void {
        values(tree.Items.flatMap(item => (item.Expr ? [item.Expr] : [])));
        tree.From.forEach(source => source.Derived && parts(source.Derived));
        conditions([...tree.From.map(source => source.On), tree.Where, tree.Having]);
        values(tree.GroupBy);
    }

    value(tree);
}
