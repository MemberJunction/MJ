/**
 * The order base views are written in, the same on every database: a view comes after every view it
 * joins.
 */

/** A join from one entity's view to another entity's view. */
export interface ViewDependency {
    /** The entity whose view contains the join. */
    From: string;
    /** The entity whose view is joined. */
    To: string;
    /** True when the join exists for a declared column: its own expression, or the name it copies. */
    Declared: boolean;
}

/** Views that need each other, through at least one declared column. */
export class ViewCycleError extends Error {
    constructor(public readonly Members: string[]) {
        super(`These views need each other through declared columns, so none of them can be written first: ${Members.join(', ')}. ` +
            'Remove one of the declared columns, or turn off IncludeRelatedEntityNameFieldInBaseView on one of the foreign keys.');
    }
}

/** Tarjan's strongly connected components, returned with each component's dependencies first. */
function components<T extends string>(nodes: T[], edges: Map<T, T[]>): T[][] {
    const index = new Map<T, number>();
    const low = new Map<T, number>();
    const stack: T[] = [];
    const onStack = new Set<T>();
    const result: T[][] = [];
    let next = 0;

    const visit = (node: T): void => {
        index.set(node, next);
        low.set(node, next);
        next++;
        stack.push(node);
        onStack.add(node);
        for (const to of edges.get(node) ?? []) {
            if (!index.has(to)) {
                visit(to);
                low.set(node, Math.min(low.get(node)!, low.get(to)!));
            }
            else if (onStack.has(to)) {
                low.set(node, Math.min(low.get(node)!, index.get(to)!));
            }
        }
        if (low.get(node) === index.get(node)) {
            const component = stack.splice(stack.indexOf(node));
            component.forEach(member => onStack.delete(member));
            result.push(component);
        }
    };

    nodes.filter(node => !index.has(node)).forEach(node => { if (!index.has(node)) visit(node); });
    return result;
}

/**
 * `keys` with every view after the views it joins, keeping the given order wherever no join forces
 * another. A loop with no declared column in it keeps its members in the given order, as before.
 * Throws {@link ViewCycleError} for a loop that a declared column is part of.
 */
export function OrderViews(keys: string[], dependencies: ViewDependency[], nameOf: (key: string) => string): string[] {
    const known = new Set(keys);
    const relevant = dependencies.filter(d => d.From !== d.To && known.has(d.From) && known.has(d.To));
    const edges = new Map<string, string[]>();
    for (const d of relevant) {
        edges.set(d.From, [...(edges.get(d.From) ?? []), d.To]);
    }
    const position = new Map(keys.map((key, i) => [key, i]));
    const ordered: string[] = [];
    for (const component of components(keys, edges)) {
        const members = new Set(component);
        if (component.length > 1 && relevant.some(d => d.Declared && members.has(d.From) && members.has(d.To))) {
            throw new ViewCycleError(component.map(nameOf).sort());
        }
        ordered.push(...component.sort((a, b) => position.get(a)! - position.get(b)!));
    }
    return ordered;
}
