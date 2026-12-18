/**
 * Pure helpers for a regression target: the source of each target, its compose project and its
 * host ports. No file access happens here.
 */

const TARGETS = {
    next: { Strict: false, Ports: { Sql: 21435, Api: 34002, Explorer: 24202 } },
    edge: { Strict: true, Ports: { Sql: 21436, Api: 34003, Explorer: 24203 } },
    lts: { Strict: true, Ports: { Sql: 21437, Api: 34004, Explorer: 24204 } },
};
const EDGE_TAG = /^v(\d+)\.(\d+)\.(\d+)-edge\.(\d+)$/;
const LTS_BRANCH = /^origin\/lts\/(\d+)(?:\.(\d+))?$/;

/** True when the number list `a` is a higher version than `b`. */
function isHigher(a, b) {
    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) return a[i] > b[i];
    }
    return false;
}

/** The item of `names` that `pattern` matches with the highest version numbers, or null. */
function newestByNumbers(names, pattern) {
    let best = null;
    for (const name of names) {
        const match = pattern.exec(name);
        if (!match) continue;
        const numbers = match.slice(1).map((part) => Number(part ?? 0));
        if (!best || isHigher(numbers, best.numbers)) best = { name, numbers };
    }
    return best ? best.name : null;
}

/** The newest `vX.Y.Z-edge.N` tag in `tags`, or null. */
export function NewestEdgeTag(tags) {
    return newestByNumbers(tags, EDGE_TAG);
}

/** The newest `origin/lts/X[.Y]` branch in `branches`, or null. */
export function NewestLtsBranch(branches) {
    return newestByNumbers(branches, LTS_BRANCH);
}

/** The plan of a target: `{ Target, Ref, Project, Strict, Ports }`. `refs` holds `Tags` and `Branches`. */
export function TargetPlan(target, refs) {
    if (!Object.hasOwn(TARGETS, target)) throw new Error(`Unknown target: ${target}`);
    const ref = target === 'next'
        ? (refs.Branches.includes('origin/next') ? 'origin/next' : null)
        : target === 'edge' ? NewestEdgeTag(refs.Tags) : NewestLtsBranch(refs.Branches);
    if (!ref) throw new Error(`No source found for the target ${target}`);
    return { Target: target, Ref: ref, Project: `mj-regression-${target}`, Strict: TARGETS[target].Strict, Ports: { ...TARGETS[target].Ports } };
}

/** The text of a compose file that replaces the host ports of the stack. */
export function PortsOverlay(ports) {
    return [
        'services:',
        '  sqlserver:',
        '    ports: !override',
        `      - "127.0.0.1:${ports.Sql}:1433"`,
        '  mjapi:',
        '    ports: !override',
        `      - "${ports.Api}:4000"`,
        '  mjexplorer:',
        '    ports: !override',
        `      - "${ports.Explorer}:4200"`,
        '',
    ].join('\n');
}
