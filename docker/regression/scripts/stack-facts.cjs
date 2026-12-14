/**
 * Writes the Open App facts of the stack to a JSON file: each app with its version in the
 * database, and the installed version of each npm package that its manifest names.
 *
 * Usage (in the test-runner container): node stack-facts.cjs <output file>
 */
const fs = require('fs');
const path = require('path');
const { connect } = require('./lib/db.cjs');

const QUERY = 'SELECT Name, Version, Status, ManifestJSON FROM __mj.OpenApp ORDER BY Name';
const PACKAGE_HOSTS = ['/app/packages/MJAPI/node_modules', '/app/packages/MJExplorer/node_modules', '/app/node_modules'];

function installedVersion(name) {
    for (const host of PACKAGE_HOSTS) {
        const file = path.join(host, name, 'package.json');
        if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8')).version ?? null;
    }
    return null;
}

/** The npm package names of a manifest, from every group under `packages`. */
function packageNames(manifestJson) {
    try {
        const groups = Object.values(JSON.parse(manifestJson ?? '{}').packages ?? {});
        return [...new Set(groups.flat().map((p) => (typeof p === 'string' ? p : p?.name)).filter(Boolean))];
    } catch {
        return [];
    }
}

async function main() {
    const output = process.argv[2];
    if (!output) throw new Error('Usage: stack-facts.cjs <output file>');
    const pool = await connect();
    const result = await pool.request().query(QUERY);
    await pool.close();
    const OpenApps = result.recordset.map((row) => ({
        Name: row.Name,
        Version: row.Version,
        Status: row.Status,
        Packages: packageNames(row.ManifestJSON).map((Name) => ({ Name, Version: installedVersion(Name) })),
    }));
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(output, `${JSON.stringify({ OpenApps }, null, 2)}\n`);
    console.log(`Stack facts of ${OpenApps.length} Open Apps written to ${output}`);
}

main().catch((error) => {
    console.error(`Stack facts: ${error.message}`);
});
