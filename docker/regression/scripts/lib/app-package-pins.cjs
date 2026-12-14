/**
 * Exact versions for the Open App packages that `mj app install --packages-only` adds. The
 * installer writes a range such as `^5.67.0`, and pnpm then installs the newest version in the
 * range, which can be newer than the app version whose database step runs.
 */

const VERSION_SPEC = /^[\^~]?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;
const WORKSPACE_SCOPE = '@memberjunction/';

/**
 * The exact version of each dependency that the install added or changed in one or more
 * package.json files. Leaves out @memberjunction packages and specs that are not a version.
 * @param {Array<{ Before: Record<string, string>, After: Record<string, string> }>} files
 *   the `dependencies` of each file before and after the install
 * @returns {Record<string, string>} package name → exact version
 */
function AppPackagePins(files) {
    const pins = {};
    for (const { Before, After } of files) {
        for (const [name, spec] of Object.entries(After)) {
            if (name.startsWith(WORKSPACE_SCOPE) || Before[name] === spec) continue;
            const match = VERSION_SPEC.exec(spec);
            if (match) pins[name] = match[1];
        }
    }
    return pins;
}

/** The npm scope of a package name (`@scope/name` → `@scope`), or '' for a name with no scope. */
function scopeOf(name) {
    return name.startsWith('@') ? name.split('/')[0] : '';
}

/**
 * The packages of the same release that the pinned packages need, directly or through each other:
 * a dependency in the scope of the package whose range starts at the package's own version, such
 * as `^5.67.0` in a 5.67.0 package. The installer adds only the packages that the app manifest
 * names, and pnpm takes the newest version in the range for the others.
 * @param {Record<string, string>} pins package name → exact version
 * @param {(name: string, version: string) => Record<string, string>} readDependencies
 *   the `dependencies` of one published package version
 * @returns {Record<string, string>} the new pins: package name → exact version
 */
function SiblingPins(pins, readDependencies) {
    const found = {};
    const queue = Object.entries(pins);
    while (queue.length > 0) {
        const [name, version] = queue.shift();
        const scope = scopeOf(name);
        if (!scope) continue;
        for (const [dependency, spec] of Object.entries(readDependencies(name, version) ?? {})) {
            if (dependency in pins || dependency in found || dependency.startsWith(WORKSPACE_SCOPE)) continue;
            if (scopeOf(dependency) !== scope || VERSION_SPEC.exec(spec)?.[1] !== version) continue;
            found[dependency] = version;
            queue.push([dependency, version]);
        }
    }
    return found;
}

module.exports = { AppPackagePins, SiblingPins };
