/**
 * Installs the Open Apps pinned in docker/regression/open-apps.json, one step at a time:
 *
 *   node open-apps.cjs packages          Image build (no database). Builds the MJ CLI (concurrency 2,
 *                                        as the test-runner image needs), points every workspace
 *                                        @memberjunction package at its workspace copy, runs
 *                                        `mj app install <repo> --version <v> --packages-only` for
 *                                        each app, pins each app package to the version that the
 *                                        installer chose, builds the workspace packages that the
 *                                        installed app packages use, then fails if a workspace
 *                                        @memberjunction package now also has a registry copy.
 *   node open-apps.cjs database          db-setup (database up). Runs `--database-only` for each app,
 *                                        in dependency order. An app that fails does not stop the
 *                                        step: it is recorded as failed, each app of the list that
 *                                        needs it is skipped, and the other apps install. The status
 *                                        of each app goes to APPS_STATUS_FILE. OPEN_APPS_STRICT=true
 *                                        stops the step at the first app that fails.
 *   node open-apps.cjs check-duplicates  Only the duplicate check.
 *
 * An entry holds its version against the same app as a dependency of a later entry: the database
 * step installs an app after the apps of the list that it needs (an installed app is not resolved
 * again) and the package step in reverse list order (the last package install sets the version).
 * The installer resolves a dependency that is not in the list, and a failure of that dependency
 * is a failure of the entry. To let the other apps install, name each app in the list.
 *
 * A version is a published version, or `release`: the newest published version that accepts the
 * MJ version of the stack.
 *
 * Every install runs with `--non-interactive`. An empty list does nothing. An entry can name
 * `disableClientPackages`: app packages that the Explorer build must not import.
 *
 * The package step also runs the import check: a client package that imports a name MJ does not
 * export is set off, and the database step records its app as `no-client`. `check-imports` runs
 * the check alone.
 *
 * GITHUB_TOKEN comes from the environment or, in an image build, from the BuildKit secret
 * `github_token` (/run/secrets/github_token). An empty token is removed, so public repos install
 * without one.
 *
 * Run from the repo root (/app in the images).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { DependencyNames, InstallTolerant, InstalledVersion, LastErrorLine } = require('./lib/open-apps-status.cjs');
const { ClientPackages, ClientImportProblems, MarkNoClient } = require('./lib/client-imports.cjs');
const { AppPackagePins, SiblingPins } = require('./lib/app-package-pins.cjs');

const LIST_PATH = process.env.OPEN_APPS_FILE || path.resolve(__dirname, '..', 'open-apps.json');
const SECRET_PATH = '/run/secrets/github_token';
const MJ_CLI = 'packages/MJCLI/bin/run.js';
const ROOT_MANIFEST = 'package.json';
const PNPM_STORE = 'node_modules/.pnpm';
const MJ_CONFIG = 'mj.config.cjs';
const MANIFEST_FILE = 'mj-app.json';
const RELEASE = 'release';
const STATUS_FILE = process.env.APPS_STATUS_FILE || '';
const STRICT = process.env.OPEN_APPS_STRICT === 'true';
const LISTED_OFF = 'set off in open-apps.json';
const CLIENT_OFF_FILE = path.resolve(__dirname, '..', 'client-off.json');
const GAP_RULES = path.resolve(__dirname, '..', '..', '..', '.github', 'scripts', 'lib', 'open-app-gaps.mjs');
/** The package.json files that `mj app install` adds app packages to: server and client. */
const APP_PACKAGE_FILES = ['packages/MJAPI/package.json', 'packages/MJExplorer/package.json'];

/** Reads and checks the pinned list: an array of { repo, version }. */
function readAppList() {
    const apps = JSON.parse(fs.readFileSync(LIST_PATH, 'utf8'));
    if (!Array.isArray(apps)) throw new Error(`${LIST_PATH} must hold a JSON array`);
    for (const app of apps) {
        if (typeof app.repo !== 'string' || !app.repo.startsWith('https://')) {
            throw new Error(`Each entry in ${LIST_PATH} needs an https "repo": ${JSON.stringify(app)}`);
        }
        if (typeof app.version !== 'string' || app.version.length === 0) {
            throw new Error(`Each entry in ${LIST_PATH} needs a "version": ${JSON.stringify(app)}`);
        }
        const disabled = app.disableClientPackages ?? [];
        if (!Array.isArray(disabled) || disabled.some((name) => typeof name !== 'string')) {
            throw new Error(`"disableClientPackages" in ${LIST_PATH} must be an array of package names: ${JSON.stringify(app)}`);
        }
    }
    return apps;
}

/** The environment for child processes, with GITHUB_TOKEN from the env or the build secret. */
function childEnv() {
    const env = { ...process.env };
    let token = (env.GITHUB_TOKEN || '').trim();
    if (!token && fs.existsSync(SECRET_PATH)) token = fs.readFileSync(SECRET_PATH, 'utf8').trim();
    if (token) env.GITHUB_TOKEN = token;
    else delete env.GITHUB_TOKEN;
    return env;
}

/** Runs a command with inherited output and exits the process when it fails. */
function run(command, args, env) {
    console.log(`$ ${command} ${args.join(' ')}`);
    const result = spawnSync(command, args, { stdio: 'inherit', env });
    if (result.status !== 0) {
        console.error(`Failed (exit ${result.status ?? result.signal}): ${command} ${args.join(' ')}`);
        process.exit(result.status || 1);
    }
}

/**
 * The installer arguments for a version of the list. With `release` the installer takes the
 * newest published version of the app that accepts the MJ version of the stack.
 */
function versionArgs(version) {
    return version === RELEASE ? [] : ['--version', version];
}

/** Runs `mj app install` with the given step flag for every app in `apps`, in order. */
function installAll(apps, stepFlag, env) {
    for (const app of apps) {
        run('node', [MJ_CLI, 'app', 'install', app.repo, ...versionArgs(app.version), stepFlag, '--non-interactive', '--verbose'], env);
    }
}

/** Reads the manifest of an app from GitHub: at its pinned version, or on the default branch for `release`. */
async function fetchManifest(app, env) {
    const [owner, repo] = new URL(app.repo).pathname.replace(/^\/|\.git$|\/$/g, '').split('/');
    const ref = app.version === RELEASE ? '' : `?ref=v${app.version}`;
    const url = `https://api.github.com/repos/${owner}/${repo}/contents/${MANIFEST_FILE}${ref}`;
    const headers = { Accept: 'application/vnd.github.raw', 'User-Agent': 'mj-regression-stack' };
    if (env.GITHUB_TOKEN) headers.Authorization = `Bearer ${env.GITHUB_TOKEN}`;
    const response = await fetch(url, { headers });
    if (!response.ok) throw new Error(`Cannot read ${MANIFEST_FILE} of ${app.repo} (version ${app.version}, HTTP ${response.status})`);
    return response.json();
}

/** Runs the database step of one app. Prints the installer output and returns `{ Ok, Error }`. */
function installDatabase(app, env) {
    const args = [MJ_CLI, 'app', 'install', app.Repo, ...versionArgs(app.Version), '--database-only', '--non-interactive', '--verbose'];
    console.log(`$ node ${args.join(' ')}`);
    const result = spawnSync('node', args, { env, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
    process.stdout.write(output);
    if (result.status === 0) return { Ok: true, Version: InstalledVersion(output) };
    console.error(`The database step of ${app.Name} failed (exit ${result.status ?? result.signal}). The other apps continue.`);
    return { Ok: false, Error: LastErrorLine(output) };
}

/** Writes the status of each app to APPS_STATUS_FILE, when it is set. */
function writeStatus(rows) {
    if (!STATUS_FILE) return;
    const mjVersion = JSON.parse(fs.readFileSync('packages/MJCore/package.json', 'utf8')).version;
    fs.mkdirSync(path.dirname(STATUS_FILE), { recursive: true });
    fs.writeFileSync(STATUS_FILE, `${JSON.stringify({ MJVersion: mjVersion, Apps: rows }, null, 2)}\n`);
    console.log(`Wrote the status of ${rows.length} Open Apps to ${STATUS_FILE}.`);
}

/**
 * The database step. Records the status of each app. In strict mode the first failure ends the
 * process with exit code 1.
 */
async function installDatabases(list, env) {
    const apps = [];
    for (const entry of list) {
        const manifest = await fetchManifest(entry, env);
        apps.push({ Name: manifest.name, Version: entry.version, Repo: entry.repo, Needs: DependencyNames(manifest) });
    }
    const installed = InstallTolerant(apps, (app) => {
        const result = installDatabase(app, env);
        if (!result.Ok && STRICT) {
            console.error(`OPEN_APPS_STRICT is set: stopping at ${app.Name}.`);
            process.exit(1);
        }
        return result;
    });
    const rows = MarkNoClient(installed, readClientOff());
    writeStatus(rows);
    for (const row of rows.filter((r) => r.Status !== 'installed')) {
        console.log(`  ${row.Name} ${row.Version}: ${row.Status}${row.NeededApp ? ` (needs ${row.NeededApp})` : ''}${row.Error ? ` — ${row.Error}` : ''}`);
    }
}

/** Names of the @memberjunction packages in the workspace (packages/**, no node_modules). */
function workspacePackageNames(dir = 'packages', depth = 0, names = new Set()) {
    if (depth > 5) return names;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name === 'node_modules' || entry.name === 'dist') continue;
        const child = path.join(dir, entry.name);
        const manifest = path.join(child, 'package.json');
        if (fs.existsSync(manifest)) {
            const name = JSON.parse(fs.readFileSync(manifest, 'utf8')).name;
            if (typeof name === 'string' && name.startsWith('@memberjunction/')) names.add(name);
        }
        workspacePackageNames(child, depth + 1, names);
    }
    return names;
}

/**
 * Adds a `workspace:*` entry to the root `pnpm.overrides` for every workspace @memberjunction
 * package, so the apps' dependencies and peers on those packages link to the workspace. App
 * packages declare ranges such as `^6.1.2`, which a prerelease workspace version does not match.
 */
function linkWorkspacePackages() {
    const manifest = JSON.parse(fs.readFileSync(ROOT_MANIFEST, 'utf8'));
    const names = [...workspacePackageNames()].sort();
    const pnpmSettings = manifest.pnpm || {};
    const overrides = { ...(pnpmSettings.overrides || {}) };
    for (const name of names) overrides[name] = 'workspace:*';
    manifest.pnpm = { ...pnpmSettings, overrides };
    fs.writeFileSync(ROOT_MANIFEST, JSON.stringify(manifest, null, 2) + '\n');
    console.log(`Linked the ${names.length} workspace @memberjunction packages for the app install (pnpm.overrides).`);
    allowModulesPurge();
}

/** The `dependencies` of each file in APP_PACKAGE_FILES; an empty object for a file that is not there. */
function appPackageFileDependencies() {
    return APP_PACKAGE_FILES.map((file) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).dependencies ?? {} : {}));
}

/** The `dependencies` of one published package version, from the npm registry. */
function registryDependencies(name, version) {
    const result = spawnSync('npm', ['view', `${name}@${version}`, 'dependencies', '--json'], { encoding: 'utf8', cwd: os.tmpdir() });
    if (result.status !== 0) throw new Error(`npm view ${name}@${version} failed: ${(result.stderr || '').trim()}`);
    const text = result.stdout.trim();
    return text ? JSON.parse(text) : {};
}

/**
 * Pins each app package that the installs added to the version that the installer chose, and the
 * packages of the same release that those packages need, with root `pnpm.overrides` entries, and
 * installs again. The installer writes a range such as `^5.67.0`, and pnpm takes the newest
 * version in it, which can be newer than the database step's version. The pin also applies where
 * another app package asks for the package.
 */
function pinAppPackages(dependenciesBefore, env) {
    const after = appPackageFileDependencies();
    const direct = AppPackagePins(dependenciesBefore.map((Before, index) => ({ Before, After: after[index] })));
    const pins = { ...direct, ...SiblingPins(direct, registryDependencies) };
    const names = Object.keys(pins).sort();
    if (names.length === 0) return;
    const manifest = JSON.parse(fs.readFileSync(ROOT_MANIFEST, 'utf8'));
    const pnpmSettings = manifest.pnpm || {};
    manifest.pnpm = { ...pnpmSettings, overrides: { ...(pnpmSettings.overrides || {}), ...pins } };
    fs.writeFileSync(ROOT_MANIFEST, JSON.stringify(manifest, null, 2) + '\n');
    console.log(`Pinned ${names.length} app packages (pnpm.overrides): ${names.map((name) => `${name}@${pins[name]}`).join(', ')}`);
    run('pnpm', ['install'], env);
}

/**
 * Lets pnpm remove node_modules with no question. The new overrides make pnpm install the
 * modules again, and a build has no terminal to confirm it.
 */
function allowModulesPurge() {
    const file = 'pnpm-workspace.yaml';
    const text = fs.readFileSync(file, 'utf8');
    if (/^confirmModulesPurge:/m.test(text)) return;
    fs.writeFileSync(file, `${text.replace(/\n*$/, '\n')}confirmModulesPurge: false\n`);
}

/** The package name of a node_modules/.pnpm folder name (`@scope+name@1.0.0_x` → `@scope/name`). */
function storeFolderPackage(folder) {
    const scoped = folder.startsWith('@');
    const at = folder.indexOf('@', scoped ? 1 : 0);
    const name = at === -1 ? folder : folder.slice(0, at);
    return scoped ? name.replace('+', '/') : name;
}

/** Workspace @memberjunction packages that a registry package (an app package) depends on. */
function workspacePackagesUsedByApps(workspace) {
    const used = new Set();
    for (const folder of fs.readdirSync(PNPM_STORE)) {
        if (folder.startsWith('@memberjunction+') || folder === 'node_modules' || folder.startsWith('.')) continue;
        const manifestPath = path.join(PNPM_STORE, folder, 'node_modules', storeFolderPackage(folder), 'package.json');
        if (!fs.existsSync(manifestPath)) continue;
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        for (const name of Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies })) {
            if (workspace.has(name)) used.add(name);
        }
    }
    return [...used].sort();
}

const ROOT_TYPES = 'node_modules/@types';

/** The names of the type packages in the root node_modules, which tsc loads for every package. */
function rootTypePackages() {
    return new Set(fs.existsSync(ROOT_TYPES) ? fs.readdirSync(ROOT_TYPES) : []);
}

/**
 * Removes the root links of type packages that the app install added. tsc loads every root type
 * package into every workspace build, and a new one can break a package that compiled before.
 * A package that declares the type package keeps its own link.
 */
function removeNewRootTypePackages(before) {
    const added = [...rootTypePackages()].filter((name) => !before.has(name));
    for (const name of added) fs.rmSync(path.join(ROOT_TYPES, name), { recursive: true, force: true });
    if (added.length > 0) console.log(`Removed ${added.length} root type packages that the app install added: ${added.join(', ')}`);
}

/**
 * Builds the workspace packages that the installed app packages use. The image build only builds
 * what MJAPI and MJExplorer depend on, and turbo does not see an app package's dependencies.
 */
function buildWorkspacePackagesUsedByApps(env) {
    const names = workspacePackagesUsedByApps(workspacePackageNames());
    if (names.length === 0) return;
    console.log(`Building the ${names.length} workspace packages that the app packages use.`);
    run('pnpm', ['exec', 'turbo', 'build', '--concurrency=2', ...names.map((name) => `--filter=${name}`)], env);
}

/**
 * Fails when node_modules/.pnpm holds a registry copy (`@memberjunction+<name>@<version>…`) of a
 * workspace package. Workspace packages are linked, so any such entry is a second copy.
 */
function checkDuplicates() {
    const workspace = workspacePackageNames();
    const store = fs.existsSync('node_modules/.pnpm') ? fs.readdirSync('node_modules/.pnpm') : [];
    const duplicates = store
        .filter((dir) => dir.startsWith('@memberjunction+'))
        .filter((dir) => workspace.has(`@memberjunction/${dir.slice('@memberjunction+'.length).split('@')[0]}`));
    if (duplicates.length > 0) {
        console.error('A workspace @memberjunction package also has a registry copy in this image:');
        for (const dir of duplicates) console.error(`  node_modules/.pnpm/${dir}`);
        console.error('Run `pnpm why <package>` in the image to see which Open App package pulls it in.');
        process.exit(1);
    }
    console.log(`No registry copies of the ${workspace.size} workspace @memberjunction packages.`);
}

/**
 * Sets `Enabled: false` on the named packages in `dynamicPackages.client` of mj.config.cjs, so
 * the Explorer build does not import them. Fails when a named package is not in the list.
 */
function disableClientPackages(names) {
    if (names.length === 0) return;
    const config = fs.readFileSync(MJ_CONFIG, 'utf8');
    const clientStart = config.indexOf('client: [', config.indexOf('dynamicPackages'));
    if (clientStart === -1) throw new Error(`${MJ_CONFIG} has no dynamicPackages.client list`);
    let clientPart = config.slice(clientStart);
    for (const name of names) {
        const entry = new RegExp(`(PackageName: "${name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}",\\s*AppName: "[^"]*",\\s*Enabled: )true`);
        if (!entry.test(clientPart)) throw new Error(`"${name}" is not an enabled package in dynamicPackages.client`);
        clientPart = clientPart.replace(entry, '$1false');
        console.log(`Disabled the client package ${name}.`);
    }
    fs.writeFileSync(MJ_CONFIG, config.slice(0, clientStart) + clientPart);
}

/** The client packages that the package step set off: `{ App, Package, Reason }`. */
function readClientOff() {
    return fs.existsSync(CLIENT_OFF_FILE) ? JSON.parse(fs.readFileSync(CLIENT_OFF_FILE, 'utf8')) : [];
}

/** The text of all files under `dir` whose name `accept` takes, joined. */
function joinedText(dir, accept, parts = []) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name === '__tests__') continue;
        const child = path.join(dir, entry.name);
        if (entry.isDirectory()) joinedText(child, accept, parts);
        else if (accept(entry.name)) parts.push(fs.readFileSync(child, 'utf8'));
    }
    return parts.join('\n');
}

/** The source folder of each workspace @memberjunction package (packages/**, no node_modules). */
function workspaceSourceDirs(dir = 'packages', depth = 0, dirs = new Map()) {
    if (depth > 5) return dirs;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name === 'node_modules' || entry.name === 'dist') continue;
        const child = path.join(dir, entry.name);
        const manifest = path.join(child, 'package.json');
        if (fs.existsSync(manifest)) {
            const name = JSON.parse(fs.readFileSync(manifest, 'utf8')).name;
            if (typeof name === 'string' && name.startsWith('@memberjunction/') && fs.existsSync(path.join(child, 'src'))) dirs.set(name, path.join(child, 'src'));
        }
        workspaceSourceDirs(child, depth + 1, dirs);
    }
    return dirs;
}

/** The built code of an installed client package, or null when the package has no dist folder. */
function clientPackageCode(name) {
    const home = [path.join('packages/MJExplorer/node_modules', name), path.join('node_modules', name)].find((dir) => fs.existsSync(path.join(dir, 'dist')));
    return home ? joinedText(path.join(home, 'dist'), (file) => /\.m?js$/.test(file)) : null;
}

/**
 * The import check. Sets off each enabled client package that imports a name MJ does not export,
 * and writes all packages that are off, with the reason, to CLIENT_OFF_FILE.
 */
async function checkClientImports(listedOff) {
    const rules = await import(GAP_RULES);
    const packages = [];
    for (const entry of ClientPackages(fs.readFileSync(MJ_CONFIG, 'utf8'))) {
        const Code = clientPackageCode(entry.Package);
        if (Code !== null) packages.push({ ...entry, Code });
    }
    const dirs = workspaceSourceDirs();
    const sources = {};
    for (const { Package } of packages.flatMap((entry) => rules.NamedImports(entry.Code))) {
        if (dirs.has(Package) && !Object.hasOwn(sources, Package)) sources[Package] = joinedText(dirs.get(Package), (file) => /\.tsx?$/.test(file));
    }
    const problems = ClientImportProblems(packages, sources, rules);
    for (const problem of problems) console.log(`Import check: ${problem.Package} (${problem.App}) imports ${problem.Missing.join(', ')}.`);
    disableClientPackages(problems.map((problem) => problem.Package));
    const off = [
        ...listedOff.map((entry) => ({ ...entry, Reason: LISTED_OFF })),
        ...problems.map((problem) => ({ App: problem.App, Package: problem.Package, Reason: problem.Missing.join(', ') })),
    ];
    fs.writeFileSync(CLIENT_OFF_FILE, `${JSON.stringify(off, null, 2)}\n`);
    console.log(`Import check: ${packages.length} client packages read, ${problems.length} set off.`);
}

async function main() {
    const step = process.argv[2];
    if (step === 'check-duplicates') return checkDuplicates();
    if (step === 'check-imports') return checkClientImports(readClientOff().filter((entry) => entry.Reason === LISTED_OFF));
    if (step !== 'packages' && step !== 'database') {
        console.error('Usage: node open-apps.cjs packages|database|check-duplicates|check-imports');
        process.exit(2);
    }
    const apps = readAppList();
    if (apps.length === 0) {
        console.log(`No Open Apps in ${LIST_PATH}; nothing to install.`);
        return;
    }
    const env = childEnv();
    if (step === 'packages') {
        run('pnpm', ['exec', 'turbo', 'build', '--concurrency=2', '--filter=@memberjunction/cli'], env);
        linkWorkspacePackages();
        const typesBefore = rootTypePackages();
        const dependenciesBefore = appPackageFileDependencies();
        installAll([...apps].reverse(), '--packages-only', env);
        pinAppPackages(dependenciesBefore, env);
        removeNewRootTypePackages(typesBefore);
        const listed = apps.flatMap((app) => app.disableClientPackages ?? []);
        const listedOff = ClientPackages(fs.readFileSync(MJ_CONFIG, 'utf8')).filter((entry) => listed.includes(entry.Package));
        disableClientPackages(listed);
        await checkClientImports(listedOff);
        buildWorkspacePackagesUsedByApps(env);
        checkDuplicates();
    } else {
        await installDatabases(apps, env);
    }
}

main().catch((err) => {
    console.error(err.message);
    process.exit(1);
});
