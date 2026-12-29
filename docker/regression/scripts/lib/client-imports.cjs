/**
 * The import check for the client packages of Open Apps. A client package that imports a name
 * MJ does not export stops the Explorer bundle for all apps, so such a package is set off
 * before the build.
 */

/** The enabled packages in `dynamicPackages.client` of the text of mj.config.cjs: `{ Package, App }`. */
function ClientPackages(configText) {
    const start = configText.indexOf('client: [', configText.indexOf('dynamicPackages'));
    if (start === -1 || !configText.includes('dynamicPackages')) return [];
    const list = configText.slice(start, configText.indexOf(']', start));
    const entry = /PackageName: "([^"]+)",\s*AppName: "([^"]*)",\s*Enabled: (true|false)/g;
    return [...list.matchAll(entry)]
        .filter((match) => match[3] === 'true')
        .map((match) => ({ Package: match[1], App: match[2] }));
}

/**
 * The client packages that cannot be in the bundle: `{ Package, App, Missing }`. `packages` holds
 * the built code of each package, `sources` the source text of each MJ package, and `rules` the
 * `NamedImports` and `ImportGaps` functions of the gap check.
 */
function ClientImportProblems(packages, sources, rules) {
    const problems = [];
    for (const { Package, App, Code } of packages) {
        const gaps = rules.ImportGaps(rules.NamedImports(Code), sources).filter((gap) => gap.Rule === 'import');
        if (gaps.length > 0) {
            problems.push({ Package, App, Missing: gaps.map((gap) => `${gap.Object} (${gap.Detail})`) });
        }
    }
    return problems;
}

/** The status rows, with `no-client` for each installed app that has a client package off. */
function MarkNoClient(rows, offPackages) {
    return rows.map((row) => {
        const off = offPackages.find((entry) => entry.App === row.Name);
        if (!off || row.Status !== 'installed') return row;
        return { ...row, Status: 'no-client', Step: 'import-check', Error: `${off.Package} is off: ${off.Reason}` };
    });
}

module.exports = { ClientPackages, ClientImportProblems, MarkNoClient };
