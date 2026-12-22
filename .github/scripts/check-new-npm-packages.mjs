/**
 * New-package npm check — informational at PR time, optionally strict at release time.
 *
 * WHY THIS EXISTS: a `@memberjunction/*` package cannot be published by `publish.yml`
 * until it exists on npm *and* carries a trusted-publisher (OIDC) configuration. npm
 * refuses to attach that configuration to a package that does not yet exist
 * (`npm trust` POSTs to `/-/package/<name>/trust`, which 404s), and creating it requires
 * an interactive 2FA challenge that no CI token can satisfy — bypass-2FA granular access
 * tokens were explicitly barred from changing trusted-publishing config on 2026-07-31.
 *
 * So the setup is irreducibly manual. Historically this check blocked PRs until an
 * org member ran the seed script, which stalled engineers and automated PRs whenever
 * a new package was introduced. Seeding new `@memberjunction/*` packages on npm is
 * owned by the release/build engineer during the edge-cut build process, NOT by PR
 * authors.
 *
 * By default this script runs in non-blocking informational mode: it detects newly
 * added publishable `@memberjunction/*` packages that are not yet ready on npm, emits
 * a GitHub Actions `::warning::` annotation plus a `$GITHUB_STEP_SUMMARY` table with
 * the exact `.github/scripts/seed-new-npm-package.sh <pkg...>` command, and exits 0.
 * Release-cut workflows that want a hard failure can pass `--strict` to exit 1.
 *
 * HOW IT VERIFIES — this is the part worth understanding. Checking that a package merely
 * *exists* is weak: a hand-published placeholder with no OIDC config passes that check and
 * still fails the release. But the config itself cannot be read from CI. The endpoint is
 * `GET /-/package/<name>/trust`, and it rejects a read-only granular token with HTTP 403
 * ("You may not perform that action with these credentials" — measured 2026-08-14). The
 * only token that can read it is write-scoped across @memberjunction: exactly the
 * long-lived credential trusted publishing exists to abolish.
 *
 * The way out is to stop asking npm whether trust is configured, and instead look at
 * something only a working trust configuration could have produced. npm provenance
 * attestations are that thing. They are public, readable unauthenticated, and they name
 * the workflow that produced the publish:
 *
 *     GET /-/npm/v1/attestations/<pkg>@<version>
 *     -> predicate.buildDefinition.externalParameters.workflow
 *        { path: '.github/workflows/publish.yml',
 *          repository: 'https://github.com/MemberJunction/MJ' }
 *
 * A package can only carry that attestation if it was published *through* the trusted
 * publisher. So `publish.yml`, dispatched with `seed_package`, publishes a seed version over
 * OIDC — which succeeds only when `npm trust github` has been run — and this gate verifies
 * the resulting attestation. Full verification, no secrets, nothing for a human to attest to.
 *
 * The seed MUST be published by publish.yml itself: npm's trusted publishing matches the
 * exact workflow filename, so a seed from any other workflow file is refused at the token
 * exchange — and this gate would reject its attestation anyway (see verifyProvenance).
 *
 * WHAT IT CHECKS: only packages *new in this PR* — publishable `@memberjunction/*` names
 * present at head but absent from the merge base. That keeps it to a couple of requests
 * rather than the ~300 `validate-npm-packages.sh` performs at publish time. This gate does
 * not replace that script; the release still verifies the whole set.
 *
 * CAVEAT: the registry is queried unauthenticated, where a *restricted* package returns 404
 * exactly like a nonexistent one. Every `@memberjunction/*` package is public, so a 404
 * here genuinely means "not created yet". If MJ ever publishes a restricted package, this
 * needs an auth token or it will report that package as missing forever.
 *
 * Usage:  node .github/scripts/check-new-npm-packages.mjs [--strict] <base-ref>
 * Exit:   0 = no new packages, all ready, or (default mode) warning emitted non-blockingly
 *         1 = with --strict: a new package is missing or unverified
 *         2 = usage error, or the check could not be completed
 */

import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** Only packages in this scope are published to npm. */
export const NPM_SCOPE = '@memberjunction/';

/** The workflow that publishes MJ. Provenance must name this exact path. */
export const PUBLISH_WORKFLOW_PATH = '.github/workflows/publish.yml';

/** Bare filename, as `npm trust github --file` wants it. */
export const PUBLISH_WORKFLOW_FILE = 'publish.yml';

/** The workflow that seeds a new package over OIDC. */
/** The workflow that seeds a new package: publish.yml itself, dispatched with `seed_package`. */
export const SEED_WORKFLOW_NAME = 'Build and publish new package versions';
/** The workflow_dispatch input on publish.yml that selects the seed path. */
export const SEED_DISPATCH_INPUT = 'seed_package';
/** The matching double-entry input; must repeat the package name exactly. */
export const SEED_CONFIRM_INPUT = 'confirm_seed_package';
/** Human-run helper that performs the create, trust and seed steps, skipping any already done. */
export const SEED_SCRIPT_PATH = '.github/scripts/seed-new-npm-package.sh';

/** The repository provenance must name, as `owner/repo`. */
export const GITHUB_REPO = 'MemberJunction/MJ';

/** The same repository as provenance spells it. */
export const GITHUB_REPO_URL = `https://github.com/${GITHUB_REPO}`;

/** dist-tag applied to seed publishes, so `latest` never points at a placeholder. */
export const SEED_DIST_TAG = 'seed';

/** `npm trust` shipped in this version; earlier CLIs have no such command. */
export const MIN_NPM_VERSION = '11.15.0';

/** Where a maintainer without npm rights goes to find someone who has them. */
export const NPM_MEMBERS_URL = 'https://www.npmjs.com/settings/memberjunction/members';

/**
 * GitHub handles of @memberjunction npm org members who can do new-package setup. Any
 * member can, not only owners. Shown without "@" so pasting the message pings nobody;
 * the author tags ONE of them. cadam11 is left out on purpose so routine setup does not
 * all land on one person.
 *
 * Hand-maintained: the npm member list is only visible to members, and npm usernames are
 * not GitHub handles. TO REFRESH: `npm org ls memberjunction`, then map by hand.
 */
export const NPM_SETUP_GITHUB_HANDLES = [
    'CaelebB-BC',
    'EL-BC',
    'hiltongr',
    'izygmunt-BC',
    'jordanfanapour',
    'MS-BC',
    'rkihm-BC',
    'SDesai-BC',
];

/** Public registry origin. */
export const REGISTRY_URL = 'https://registry.npmjs.org';

/** Guards against a runaway tree walk; the monorepo is nowhere near this. */
export const MAX_MANIFESTS = 2000;

/** A PR adding more than this many packages at once is a mistake worth stopping on. */
export const MAX_NEW_PACKAGES = 50;

/** Bounded retries for a request that neither succeeds nor 404s. */
export const NPM_MAX_RETRIES = 3;

/** Backoff between retries, in milliseconds. */
export const NPM_RETRY_DELAY_MS = 2000;

/** Verdicts a new package can receive. Order matters: each implies the previous passed. */
export const STATUS = {
    MISSING: 'missing',
    NO_PROVENANCE: 'no-provenance',
    WRONG_PROVENANCE: 'wrong-provenance',
    READY: 'ready',
};

// ---------------------------------------------------------------------------
// Pure functions — no I/O, directly unit tested.
// ---------------------------------------------------------------------------

/**
 * Parse one package.json into the two facts this gate cares about.
 * Throws on malformed JSON rather than skipping: a manifest this gate cannot read is a
 * manifest whose publishability it cannot rule on.
 */
export function parseManifest(json, path) {
    let parsed;
    try {
        parsed = JSON.parse(json);
    } catch (err) {
        throw new Error(`Invalid JSON in ${path}: ${err.message}`);
    }
    const name = typeof parsed.name === 'string' ? parsed.name : null;
    return { path, name, isPrivate: parsed.private === true };
}

/**
 * Reduce manifests to the set of names npm would actually receive.
 * Private packages are excluded because changesets never publishes them
 * (`packages.filter(pkg => !pkg.packageJson.private)`), so requiring an npm entry for one
 * would gate on a question with no bearing on the outcome.
 */
export function publishableNames(manifests) {
    const names = new Set();
    for (const manifest of manifests) {
        if (!manifest.name || !manifest.name.startsWith(NPM_SCOPE)) {
            continue;
        }
        if (manifest.isPrivate) {
            continue;
        }
        names.add(manifest.name);
    }
    return names;
}

/**
 * Names newly publishable on this branch: present at head, absent at the merge base.
 * Flipping `private: true` to `false` counts as new, which is correct — that package has
 * never been published either.
 */
export function diffNewPackages(baseNames, headNames) {
    return [...headNames].filter((name) => !baseNames.has(name)).sort();
}

/** Keep only tracked manifests under packages/, excluding any vendored copies. */
export function selectManifestPaths(gitOutput) {
    return gitOutput
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.endsWith('/package.json') || line === 'package.json')
        .filter((line) => !line.includes('node_modules/'));
}

/**
 * Which published version to demand provenance for.
 * Prefers the seed tag, since a package new in this PR should have nothing else. Falls
 * back to `latest` so a package seeded by some other route still verifies.
 */
export function selectVersionToVerify(packument) {
    const tags = packument?.['dist-tags'] ?? {};
    return tags[SEED_DIST_TAG] ?? tags.latest ?? null;
}

/**
 * Pull the workflow identity out of an npm attestation document.
 * npm returns several attestations per version (a publish attestation and a SLSA
 * provenance one); only the provenance carries `buildDefinition`, so the others are
 * skipped rather than treated as malformed.
 */
export function extractProvenance(attestationDoc) {
    for (const attestation of attestationDoc?.attestations ?? []) {
        const payload = attestation?.bundle?.dsseEnvelope?.payload;
        if (!payload) {
            continue;
        }
        let statement;
        try {
            statement = JSON.parse(Buffer.from(payload, 'base64').toString('utf8'));
        } catch {
            // A single unparseable envelope must not mask a valid one alongside it.
            continue;
        }
        const workflow = statement?.predicate?.buildDefinition?.externalParameters?.workflow;
        if (workflow) {
            return { path: workflow.path ?? null, repository: workflow.repository ?? null, ref: workflow.ref ?? null };
        }
    }
    return null;
}

/**
 * Does this provenance prove MJ's own trusted publisher produced the package?
 * Both fields must match: the right workflow in the wrong repository, or the wrong
 * workflow in the right repository, is not the identity `publish.yml` will present.
 */
export function verifyProvenance(provenance) {
    if (!provenance) {
        return { ok: false, reason: 'no provenance attestation found' };
    }
    if (provenance.repository !== GITHUB_REPO_URL) {
        return { ok: false, reason: `built from ${provenance.repository ?? 'an unknown repository'}, expected ${GITHUB_REPO_URL}` };
    }
    if (provenance.path !== PUBLISH_WORKFLOW_PATH) {
        return { ok: false, reason: `built by ${provenance.path ?? 'an unknown workflow'}, expected ${PUBLISH_WORKFLOW_PATH}` };
    }
    return { ok: true, reason: 'provenance names the MJ publish workflow' };
}

/** Status label used in log lines and step summary tables. */
const STATUS_LABELS = {
    [STATUS.MISSING]: 'NOT ON NPM',
    [STATUS.NO_PROVENANCE]: 'NOT SEEDED',
    [STATUS.WRONG_PROVENANCE]: 'BAD PROVENANCE',
    [STATUS.READY]: 'ready',
};

/**
 * Parse CLI arguments. Supports `<base-ref>` with an optional `--strict` flag in
 * either position.
 */
export function parseArgs(argv) {
    let baseRef = null;
    let strict = false;

    for (const arg of argv) {
        if (arg === '--strict') {
            strict = true;
            continue;
        }
        if (arg.startsWith('-')) {
            return { baseRef: null, strict, error: `Unknown flag: ${arg}` };
        }
        if (baseRef !== null) {
            return { baseRef: null, strict, error: `Unexpected extra argument: ${arg}` };
        }
        baseRef = arg;
    }

    if (!baseRef) {
        return { baseRef: null, strict, error: 'Missing required <base-ref> argument.' };
    }
    return { baseRef, strict, error: null };
}

/** One line per package, aligned, so a multi-package report stays readable. */
export function formatVerdictLine({ name, status, detail }) {
    const label = STATUS_LABELS[status];
    return `  ${label.padEnd(15)} ${name}${detail ? ` — ${detail}` : ''}`;
}

/**
 * Single-line GitHub Actions workflow warning annotation for non-blocking PR visibility.
 * Escapes control characters per GitHub Actions workflow command rules.
 */
export function formatWarningAnnotation(verdicts) {
    const pending = verdicts.filter((v) => v.status !== STATUS.READY);
    const names = pending.map((v) => v.name);
    const command = `${SEED_SCRIPT_PATH} ${names.join(' ')}`;
    const message =
        `${pending.length} new package(s) need npm seeding by the release/build engineer during edge cut: ` +
        `${names.join(', ')}. Run: ${command}`;
    const escaped = message.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
    return `::warning title=New npm package seeding needed (non-blocking)::${escaped}`;
}

/**
 * Non-blocking PR notice explaining that new-package npm seeding is owned by the
 * release/build engineer during edge cut.
 */
export function formatGateNotice(verdicts) {
    const pending = verdicts.filter((v) => v.status !== STATUS.READY);
    const names = pending.map((v) => v.name);
    const command = `${SEED_SCRIPT_PATH} ${names.join(' ')}`;

    return `
================================================================================
NOTICE (non-blocking): ${pending.length} new package(s) need npm seeding before release
================================================================================

${pending.map(formatVerdictLine).join('\n')}

This PR is NOT blocked. Creating and seeding new @memberjunction/* packages on npm
requires interactive 2FA and is handled by the release/build engineer during the
edge-cut build process rather than at PR time.

Release/build engineer command:

     ${command}

(Pass --strict to check-new-npm-packages.mjs in release-cut workflows to exit non-zero.)
Reference: NEW_PACKAGE_SETUP.md, and DEPLOYMENT.md Step 5.
================================================================================
`.trimStart();
}

/**
 * Markdown summary written to `$GITHUB_STEP_SUMMARY` so the release/build engineer and
 * reviewers see a structured table without expanding raw logs.
 */
export function formatStepSummary(verdicts, { strict = false } = {}) {
    const pending = verdicts.filter((v) => v.status !== STATUS.READY);
    if (pending.length === 0) {
        return `## New package npm check\n\nAll ${verdicts.length} new package(s) verified against \`${GITHUB_REPO_URL}/${PUBLISH_WORKFLOW_PATH}\`.\n`;
    }

    const names = pending.map((v) => v.name);
    const command = `${SEED_SCRIPT_PATH} ${names.join(' ')}`;
    const modeLabel = strict
        ? 'BLOCKED (`--strict` mode)'
        : 'Informational only (non-blocking on PRs)';

    const rows = pending.map((v) => {
        const label = STATUS_LABELS[v.status];
        const detail = (v.detail ?? '').replaceAll('|', '\\|');
        return `| \`${v.name}\` | \`${label}\` | ${detail} |`;
    });

    return [
        '## New package npm check',
        '',
        `**Status:** ${modeLabel} — **${pending.length}** new package(s) need npm seeding by the release/build engineer during edge cut.`,
        '',
        '| Package | Status | Details |',
        '| --- | --- | --- |',
        ...rows,
        '',
        '### Release/build engineer command',
        '',
        '```bash',
        command,
        '```',
        '',
        strict
            ? '> Failed because `--strict` was passed.'
            : '> This check does **not** block PR merges. New-package npm seeding requires interactive 2FA and is owned by the release/build engineer during edge cut. Pass `--strict` in release-cut workflows to fail on unseeded packages.',
        '',
    ].join('\n');
}

/**
 * The whole point of the gate: tell the PR author exactly what to do, and what to do if
 * they cannot do it. Kept pure so its wording is covered by tests.
 */
export function formatGateFailure(verdicts) {
    const blocked = verdicts.filter((v) => v.status !== STATUS.READY);
    const names = blocked.map((v) => v.name);
    const first = names[0];
    const needsCreating = blocked.filter((v) => v.status === STATUS.MISSING).map((v) => v.name);
    const createStep = (needsCreating.length ? needsCreating : names)
        .map((name) => `     npx setup-npm-trusted-publish ${name}`)
        .join('\n');
    const trustStep = names
        .map(
            (name) =>
                `     npm trust github ${name} \\\n` +
                `       --file ${PUBLISH_WORKFLOW_FILE} --repo ${GITHUB_REPO} --allow-publish -y`
        )
        .join('\n');

    return `
================================================================================
BLOCKED: ${blocked.length} new package(s) are not ready to publish
================================================================================

${blocked.map(formatVerdictLine).join('\n')}

These packages are new in this PR. Each must exist on npm AND have a trusted-publisher
(OIDC) configuration before this PR merges, or the next release fails partway through.

Creating them cannot be automated: npm will not attach a trusted-publisher config to a
package that does not exist, and creating one needs an interactive 2FA challenge no CI
token may satisfy. Doing it here, at PR time, keeps it off the release critical path.

--------------------------------------------------------------------------------
HOW TO FIX (about 5 minutes, plus one 2FA prompt)
--------------------------------------------------------------------------------

Shortcut: after steps 1 and 2, run steps 3 to 5 in one go from a checkout of this repo.
It skips any step already done, so it is safe to re-run, and waits for the attestation:

     ${SEED_SCRIPT_PATH} ${names.join(' ')}

1. Upgrade your npm CLI. \`npm trust\` requires ${MIN_NPM_VERSION} or newer:

     npm install -g npm@^11.15.0
     npm --version

2. Log in. Your account needs 2FA enabled — the trust API rejects granular access
   tokens that bypass 2FA:

     npm login

3. Create the package on npm. It must exist before step 4 will work:

${createStep}

4. Attach the trusted-publisher config so ${PUBLISH_WORKFLOW_FILE} can publish it:

${trustStep}

   You get one 2FA prompt. Setting up several packages? The npm website offers a
   "skip 2FA for the next 5 minutes" option during that prompt — tick it and the rest
   run without further prompts.

5. Seed the package over OIDC. In the Actions tab, run the "${SEED_WORKFLOW_NAME}"
   workflow (Run workflow, default ref). Fill in exactly two fields, both with the package
   name: ${SEED_DISPATCH_INPUT} and ${SEED_CONFIRM_INPUT}. Leave every other field alone.
   It publishes a seed version using the trusted publisher, so it
   succeeds ONLY if step 4 actually worked. Nothing else in that workflow runs — no build,
   no release.

6. Re-run this check. It reads the public provenance attestation the seed left behind
   and confirms it names ${GITHUB_REPO} / ${PUBLISH_WORKFLOW_PATH}.

Nothing to paste, nothing to take on trust — step 5 is the proof, and step 6 reads it.
You can check the same thing yourself at any time:

     curl -s ${REGISTRY_URL}/-/npm/v1/attestations/${first ? registryNameSegment(first) : '<name>'}@<version>

--------------------------------------------------------------------------------
IF YOU DO NOT HAVE NPM ACCESS
--------------------------------------------------------------------------------

Any member of the @memberjunction npm org can run steps 1 to 6 — owner rights are not
needed. Most PR authors are not members. That is expected — hand it off:

1. Before asking, check this PR really needs a new published package. Every package is
   permanent npm surface and install weight for every consumer. If the code can live in
   an existing package, or several new packages can be one, do that instead.

2. Ask ONE org member, ideally your PR reviewer if they are one, and give them this so
   they need no other context. Members on GitHub (tag just one):

     ${NPM_SETUP_GITHUB_HANDLES.join(', ')}

   Members can see the authoritative list at ${NPM_MEMBERS_URL}.

     New package npm setup needed before merge:
${names.map((name) => `       ${name}`).join('\n')}
     Run: ${SEED_SCRIPT_PATH} ${names.join(' ')}
     (Repo ${GITHUB_REPO}, workflow ${PUBLISH_WORKFLOW_FILE}, allow-publish, no environment.)

3. If a release is imminent, raise it with the build engineer running it — a missing
   package stops the publish partway through, which is far more expensive to unwind
   than a blocked PR.

Do NOT work around this by marking the package \`"private": true\` unless it genuinely
should never be published. This gate skips private packages, so that silences the error
without solving it, and the package quietly ships to nobody.

Reference: NEW_PACKAGE_SETUP.md, and DEPLOYMENT.md Step 5.
================================================================================
`.trimStart();
}

// ---------------------------------------------------------------------------
// I/O — git, the filesystem, and the npm registry.
// ---------------------------------------------------------------------------

/** Run git and return stdout. Throws with git's own stderr on failure. */
function git(args) {
    return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

/**
 * Manifest paths tracked under packages/ at `ref`, or in the working tree when ref is null.
 * Uses git rather than a directory walk so ignored trees (node_modules, dist) never appear.
 */
export function listManifestPaths(ref) {
    const output = ref
        ? git(['ls-tree', '-r', '--name-only', ref, '--', 'packages'])
        : git(['ls-files', '--', 'packages']);
    const paths = selectManifestPaths(output);
    if (paths.length > MAX_MANIFESTS) {
        throw new Error(`Found ${paths.length} manifests under packages/, above the ${MAX_MANIFESTS} cap`);
    }
    return paths;
}

/** Read one manifest at `ref`, or from the working tree when ref is null. */
function readManifestAt(ref, path) {
    return ref ? git(['show', `${ref}:${path}`]) : readFileSync(path, 'utf8');
}

/** The set of publishable package names at `ref` (null = working tree). */
export function collectPublishableNames(ref) {
    const paths = listManifestPaths(ref);
    const manifests = paths.map((path) => parseManifest(readManifestAt(ref, path), path));
    return publishableNames(manifests);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * GET a registry document, returning `{ status, body }` where body is parsed JSON or null.
 * 200 and 404 are answers and returned immediately. Anything else is retried, then raised —
 * never downgraded to "missing", because a network blip that reads as a missing package
 * would block a PR for no reason.
 */
export async function fetchRegistryJson(url, fetchImpl = fetch, delayMs = NPM_RETRY_DELAY_MS) {
    let lastFailure = 'no attempt made';

    for (let attempt = 1; attempt <= NPM_MAX_RETRIES; attempt++) {
        let response = null;
        try {
            response = await fetchImpl(url, { headers: { accept: 'application/json' } });
        } catch (err) {
            lastFailure = `network error: ${err.message}`;
        }

        if (response && response.status === 404) {
            return { status: 404, body: null };
        }
        if (response && response.status === 200) {
            try {
                return { status: 200, body: await response.json() };
            } catch (err) {
                lastFailure = `unparseable JSON: ${err.message}`;
            }
        } else if (response) {
            lastFailure = `HTTP ${response.status}`;
        }

        if (attempt < NPM_MAX_RETRIES) {
            console.log(`   Retry ${attempt}/${NPM_MAX_RETRIES} for ${url} (${lastFailure})`);
            await sleep(delayMs);
        }
    }

    throw new Error(
        `Could not read ${url} after ${NPM_MAX_RETRIES} attempts (${lastFailure}). ` +
            `Check https://status.npmjs.org/ and re-run.`
    );
}

/**
 * A package name as it appears in a registry URL path: the scope separator is
 * percent-encoded (npm's own convention), every occurrence.
 */
function registryNameSegment(name) {
    return name.replace(/\//g, '%2f');
}

/** Registry path for a scoped package name. */
export function packumentUrl(name) {
    return `${REGISTRY_URL}/${registryNameSegment(name)}`;
}

/** Registry path for one version's attestations. */
export function attestationUrl(name, version) {
    return `${REGISTRY_URL}/-/npm/v1/attestations/${registryNameSegment(name)}@${version}`;
}

/**
 * Decide whether one new package is ready to be published by `publish.yml`.
 * Three questions in order, each only meaningful if the previous passed: does it exist,
 * was it published through a trusted publisher, and was that publisher ours.
 */
export async function classifyPackage(name, fetchImpl = fetch, delayMs = NPM_RETRY_DELAY_MS) {
    const packument = await fetchRegistryJson(packumentUrl(name), fetchImpl, delayMs);
    if (packument.status === 404) {
        return { name, status: STATUS.MISSING, detail: 'package does not exist on npm' };
    }

    const version = selectVersionToVerify(packument.body);
    if (!version) {
        return { name, status: STATUS.NO_PROVENANCE, detail: 'package exists but has no published version' };
    }

    const attestations = await fetchRegistryJson(attestationUrl(name, version), fetchImpl, delayMs);
    if (attestations.status === 404) {
        return { name, status: STATUS.NO_PROVENANCE, detail: `${version} has no provenance — seed workflow not run` };
    }

    const verdict = verifyProvenance(extractProvenance(attestations.body));
    return verdict.ok
        ? { name, status: STATUS.READY, detail: `${version} ${verdict.reason}` }
        : { name, status: STATUS.WRONG_PROVENANCE, detail: `${version} ${verdict.reason}` };
}

/** Append markdown to `$GITHUB_STEP_SUMMARY` when running inside GitHub Actions. */
function writeStepSummary(markdown, summaryPath = process.env.GITHUB_STEP_SUMMARY) {
    if (!summaryPath) {
        return;
    }
    appendFileSync(summaryPath, `${markdown}\n`, 'utf8');
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export async function main(argv, deps = {}) {
    const {
        collectNames = collectPublishableNames,
        classify = classifyPackage,
        summaryPath = process.env.GITHUB_STEP_SUMMARY,
        stdout = console.log,
        stderr = console.error,
    } = deps;

    const { baseRef, strict, error } = parseArgs(argv);
    if (error || !baseRef) {
        stderr(error ?? 'Missing required <base-ref> argument.');
        stderr('Usage: node .github/scripts/check-new-npm-packages.mjs [--strict] <base-ref>');
        return 2;
    }

    stdout(`Comparing publishable packages against ${baseRef}...`);
    const baseNames = collectNames(baseRef);
    const headNames = collectNames(null);
    const added = diffNewPackages(baseNames, headNames);

    if (added.length === 0) {
        const message = `No new publishable packages in this PR (${headNames.size} total, unchanged).`;
        stdout(message);
        writeStepSummary(`## New package npm check\n\n${message}\n`, summaryPath);
        return 0;
    }
    if (added.length > MAX_NEW_PACKAGES) {
        stderr(`This PR adds ${added.length} packages, above the ${MAX_NEW_PACKAGES} cap. Split it.`);
        return 2;
    }

    stdout(`New publishable package(s) in this PR: ${added.length}`);
    const verdicts = [];
    for (const name of added) {
        const verdict = await classify(name);
        stdout(formatVerdictLine(verdict));
        verdicts.push(verdict);
    }

    writeStepSummary(formatStepSummary(verdicts, { strict }), summaryPath);

    if (verdicts.every((verdict) => verdict.status === STATUS.READY)) {
        stdout(`All ${added.length} new package(s) verified against ${GITHUB_REPO_URL}/${PUBLISH_WORKFLOW_PATH}.`);
        return 0;
    }

    if (strict) {
        stderr(formatGateFailure(verdicts));
        return 1;
    }

    stdout(formatWarningAnnotation(verdicts));
    stdout(formatGateNotice(verdicts));
    return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
    main(process.argv.slice(2))
        .then((code) => process.exit(code))
        .catch((err) => {
            console.error(`Check could not be completed: ${err.message}`);
            process.exit(2);
        });
}
