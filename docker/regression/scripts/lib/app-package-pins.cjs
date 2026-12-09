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

module.exports = { AppPackagePins };
