/**
 * Pure helpers for the tolerant Open App install: the install order, the status of each app
 * after the database step, and the error line of a failed install. No file or network access.
 *
 * An app here is `{ Name, Version, Needs }`, where `Needs` holds the names of the apps its
 * manifest lists as dependencies.
 */

const ANSI = /\u001b\[[0-9;]*m/g;

/** The names of the apps a manifest (`mj-app.json`) lists as dependencies. */
function DependencyNames(manifest) {
    const dependencies = manifest.dependencies ?? {};
    return Array.isArray(dependencies) ? dependencies.map((d) => d.name) : Object.keys(dependencies);
}

/** The apps in an order where each app comes after the apps of the list that it needs. */
function InstallOrder(apps) {
    const byName = new Map(apps.map((app) => [app.Name, app]));
    const ordered = [];
    const seen = new Set();
    const visit = (app) => {
        if (seen.has(app.Name)) return;
        seen.add(app.Name);
        for (const name of app.Needs) if (byName.has(name)) visit(byName.get(name));
        ordered.push(app);
    };
    for (const app of apps) visit(app);
    return ordered;
}

/**
 * Installs the apps in dependency order with `install(app)`, which returns `{ Ok, Error, Version }`.
 * `Version` is the version the installer chose, when it reports one.
 * A failed app does not stop the others: it is recorded as `failed`, and each app that needs an
 * app that is not installed is recorded as `skipped` and not tried. Returns one status row for
 * each app.
 */
function InstallTolerant(apps, install) {
    const status = new Map();
    const rows = [];
    for (const app of InstallOrder(apps)) {
        const row = { Name: app.Name, Version: app.Version };
        const absent = app.Needs.find((name) => status.has(name) && status.get(name) !== 'installed');
        if (absent !== undefined) {
            Object.assign(row, { Status: 'skipped', Step: 'database', NeededApp: absent });
        } else {
            const result = install(app);
            if (result.Ok) Object.assign(row, { Version: result.Version ?? app.Version, Status: 'installed' });
            else Object.assign(row, { Status: 'failed', Step: 'database', Error: result.Error });
        }
        status.set(app.Name, row.Status);
        rows.push(row);
    }
    return rows;
}

/** The version the installer reports as installed, or undefined. */
function InstalledVersion(output) {
    return /Successfully installed \S+ v(\S+)/.exec(output.replace(ANSI, ''))?.[1];
}

/** The last line of an installer output that names an error, else its last line with text. */
function LastErrorLine(output) {
    const lines = output.replace(ANSI, '').split('\n').map((line) => line.trim()).filter(Boolean);
    const errors = lines.filter((line) => /\b(error|failed)\b/i.test(line) && !/^at /.test(line) && !/^done\b/i.test(line));
    return errors.at(-1) ?? lines.at(-1) ?? '';
}

module.exports = { DependencyNames, InstallOrder, InstallTolerant, InstalledVersion, LastErrorLine };
