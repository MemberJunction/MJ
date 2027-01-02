/**
 * GitHub client for fetching Open App manifests and migrations.
 *
 * Retrieves mj-app.json manifests, lists available releases, and downloads
 * migration/metadata files from GitHub repositories using the GitHub REST API
 * via Octokit (@octokit/rest). Everything runs IN-PROCESS — no `git`/`gh`
 * shell-outs — mirroring the Octokit usage in `@memberjunction/schema-engine`'s
 * RuntimeSchemaManager.
 */
import { writeFileSync, mkdirSync, existsSync, openSync, writeSync, closeSync, rmSync, rmdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { createGunzip, gunzipSync } from 'node:zlib';
import { Octokit } from '@octokit/rest';
// Already a dependency of this package (package.json) and already used by
// install/install-orchestrator.ts. Version parsing, precedence and prerelease detection all come
// from here rather than being hand-rolled, so the next semver edge case is the library's problem.
import semver from 'semver';
import { MAX_MIGRATION_DIRECTORY_DEPTH } from '../manifest/migration-layout.js';

/**
 * Options for configuring the GitHub client.
 */
export interface GitHubClientOptions {
    /** Default personal access token for private repos */
    Token?: string;
    /**
     * Per-repository token overrides. Keys are GitHub repository URLs
     * (e.g., 'https://github.com/NorthstarOrg/SampleApp'). When a function
     * receives a repo URL, it checks this map first before falling back
     * to the default Token.
     */
    TokenMap?: Record<string, string>;
    /**
     * Where {@link Token} came from, so a message about a rejected credential can name the one that
     * was used. Unset when the caller did not say; the message then refers to "the supplied token".
     */
    TokenSource?: GitHubTokenSource;
}

/**
 * Where {@link GitHubClientOptions.Token} came from: `openApps.github.token` in mj.config.cjs, or
 * the `GITHUB_TOKEN` environment variable. The config value wins when both are set.
 */
export type GitHubTokenSource = 'Config' | 'Environment';

/**
 * Represents a GitHub release / tag.
 */
export interface GitHubRelease {
    /** Tag name (e.g., 'v1.2.0') */
    TagName: string;
    /** Whether this is a pre-release */
    PreRelease: boolean;
    /** Whether this is a draft */
    Draft: boolean;
    /** Release creation date */
    CreatedAt: string;
}

/**
 * Result of fetching a manifest from GitHub.
 */
export interface ManifestFetchResult {
    /** Whether the fetch succeeded */
    Success: boolean;
    /** The raw manifest JSON string (if successful) */
    ManifestJSON?: string;
    /** Error message if the fetch failed */
    ErrorMessage?: string;
}

/**
 * Result of validating an arbitrary git ref (branch, tag, or commit SHA) in a GitHub repository.
 */
export interface GitRefValidationResult {
    /** Whether the ref exists in the repository */
    Exists: boolean;
    /** Resolved commit SHA when the ref exists and the API returned one */
    CommitSha?: string;
    /**
     * When `Exists` is false, indicates whether the repository itself was confirmed readable.
     * `true` means the repo is accessible and simply does not have this ref (safe for fallback);
     * `false` means the repo is private/unreadable or visibility could not be determined.
     */
    RepoReadable?: boolean;
    /** Error message if the ref does not exist or could not be validated */
    ErrorMessage?: string;
}

/**
 * Result of downloading migrations from GitHub.
 */
export interface MigrationDownloadResult {
    /** Whether the download succeeded */
    Success: boolean;
    /** Local path where migrations were saved */
    LocalPath?: string;
    /** List of migration file names downloaded */
    Files?: string[];
    /** Error message if the download failed */
    ErrorMessage?: string;
    /** True when the requested directory did not exist or contained no `.sql` files */
    NotFound?: boolean;
}

/**
 * Strips leading and trailing `/` from an in-repo path.
 *
 * DELIBERATELY NOT A REGEX. The obvious `replace(/^\/+|\/+$/g, '')` is quadratic in a run of
 * slashes — the `\/+$` alternative is retried from every index and gives the run back one
 * character at a time — and the strings reaching here come from a repository URL, which is
 * caller-supplied. CodeQL flags exactly that shape. Index arithmetic is linear and says the same
 * thing.
 */
function trimSlashes(value: string): string {
    let start = 0;
    let end = value.length;
    while (start < end && value.charCodeAt(start) === 47 /* / */) start++;
    while (end > start && value.charCodeAt(end - 1) === 47 /* / */) end--;
    return value.slice(start, end);
}

/** `trimSlashes`, preserving `undefined` the way the optional chaining it replaces did. */
function SubpathOrUndefined(value: string | undefined): string | undefined {
    return value === undefined ? undefined : trimSlashes(value);
}

/**
 * Parses a GitHub repository URL into owner, repo, and an optional in-repo subpath.
 *
 * Supports two forms:
 *  - Single-app repo (the app's `mj-app.json` lives at the repo root):
 *    `https://github.com/acme/mj-crm` → `{ Owner: 'acme', Repo: 'mj-crm' }`
 *  - Multi-app repo (the app lives in a subdirectory — enables many apps per repo):
 *    `https://github.com/MemberJunction/Integrations/CRM/HubSpot`
 *    → `{ Owner: 'MemberJunction', Repo: 'Integrations', Subpath: 'CRM/HubSpot' }`
 *
 * `Subpath` is `undefined` for the single-app form, so existing callers that
 * only read `Owner`/`Repo` are unaffected (fully backwards compatible).
 *
 * @param repoUrl - GitHub URL, optionally with a trailing in-repo path
 * @returns Parsed owner, repo, and optional subpath, or null if invalid
 */
function TrimLeadingSlashes(value: string): string {
    let start = 0;
    while (start < value.length && value.charCodeAt(start) === 47) {
        start++;
    }
    return value.slice(start);
}

function TrimSlashes(value: string): string {
    let start = 0;
    let end = value.length;
    while (start < end && value.charCodeAt(start) === 47) {
        start++;
    }
    while (end > start && value.charCodeAt(end - 1) === 47) {
        end--;
    }
    return value.slice(start, end);
}

export function ParseGitHubUrl(repoUrl: string): { Owner: string; Repo: string; Subpath?: string } | null {
    // Capture owner, repo (stopping at the next slash / query / fragment), then any
    // remaining path segments as the subpath. No `$` anchor so query/fragment are tolerated.
    const hostIdx = repoUrl.indexOf('github.com/');
    if (hostIdx < 0) {
        return null;
    }
    const afterHost = repoUrl.slice(hostIdx + 'github.com/'.length);
    let endIdx = afterHost.length;
    const qIdx = afterHost.indexOf('?');
    if (qIdx >= 0 && qIdx < endIdx) endIdx = qIdx;
    const hIdx = afterHost.indexOf('#');
    if (hIdx >= 0 && hIdx < endIdx) endIdx = hIdx;
    const pathPart = TrimSlashes(afterHost.slice(0, endIdx));
    const firstSlash = pathPart.indexOf('/');
    if (firstSlash <= 0) {
        return null;
    }
    const owner = pathPart.slice(0, firstSlash);
    const remainder = pathPart.slice(firstSlash + 1);
    const secondSlash = remainder.indexOf('/');
    const rawRepo = secondSlash >= 0 ? remainder.slice(0, secondSlash) : remainder;
    if (!rawRepo) {
        return null;
    }
    const repo = rawRepo.endsWith('.git') ? rawRepo.slice(0, -4) : rawRepo;
    if (!repo) {
        return null;
    }
    const rawSubpath = secondSlash >= 0 ? TrimSlashes(remainder.slice(secondSlash + 1)) : '';
    const subpath = rawSubpath.length > 0 ? rawSubpath : undefined;
    return { Owner: owner, Repo: repo, Subpath: subpath };
}

/**
 * Resolves the appropriate token for a given repository URL.
 * Checks the TokenMap first, then falls back to the default Token.
 *
 * A TokenMap entry matches by normalized URL first, then by repository (owner/repo). The second
 * pass is what lets a multi-app install URL (`https://github.com/<owner>/<repo>/<subpath>`, passed
 * through as-is) use an entry keyed by the repository URL: a GitHub credential grants access to a
 * repository, not to a path inside it. An entry keyed by the exact subpath URL still wins.
 */
function ResolveToken(repoUrl: string, options: GitHubClientOptions): string | undefined {
    return ResolveCredential(repoUrl, options)?.Token;
}

/** A resolved token plus a description of where it came from, for messages that name it. */
type ResolvedCredential = {
    Token: string;
    Source: string;
    /** True for a token from mj.config.cjs, which takes precedence over GITHUB_TOKEN. */
    FromConfig: boolean;
};

/**
 * {@link ResolveToken} with the token's origin: the `openApps.github.tokens` entry that matched, or
 * {@link GitHubClientOptions.Token} described by {@link GitHubClientOptions.TokenSource}.
 */
function ResolveCredential(repoUrl: string, options: GitHubClientOptions): ResolvedCredential | undefined {
    if (options.TokenMap) {
        const entries = Object.entries(options.TokenMap);
        const normalized = normalizeRepoUrl(repoUrl);
        const repoKey = repositoryKey(repoUrl);
        const match = entries.find(([mapUrl]) => normalizeRepoUrl(mapUrl) === normalized)
            ?? (repoKey ? entries.find(([mapUrl]) => repositoryKey(mapUrl) === repoKey) : undefined);
        if (match) {
            return { Token: match[1], Source: `the openApps.github.tokens entry for ${match[0]} in mj.config.cjs`, FromConfig: true };
        }
    }
    if (!options.Token) {
        return undefined;
    }
    switch (options.TokenSource) {
        case 'Config':
            return { Token: options.Token, Source: 'openApps.github.token in mj.config.cjs', FromConfig: true };
        case 'Environment':
            return { Token: options.Token, Source: 'the GITHUB_TOKEN environment variable', FromConfig: false };
        default:
            return { Token: options.Token, Source: 'the supplied token', FromConfig: false };
    }
}

/** `owner/repo`, lowercased, for a GitHub URL with or without a subpath; null if it is not one. */
function repositoryKey(url: string): string | null {
    const parsed = ParseGitHubUrl(url);
    return parsed ? `${parsed.Owner}/${parsed.Repo}`.toLowerCase() : null;
}

/**
 * Normalizes a GitHub repo URL for comparison: strips trailing .git, trailing slash,
 * and lowercases for case-insensitive matching.
 */
function normalizeRepoUrl(url: string): string {
    return url.replace(/\.git$/, '').replace(/\/$/, '').toLowerCase();
}

/**
 * Creates an in-process Octokit client for a given repo URL, resolving the
 * appropriate token from the client options.
 */
function CreateOctokit(repoUrl: string, options: GitHubClientOptions): Octokit {
    const octokit = new Octokit({ auth: ResolveToken(repoUrl, options), userAgent: 'open-app-engine' });
    // An install chain makes hundreds of GitHub calls (manifests, tags, every migration file of
    // every dependency). One dropped connection used to fail the whole chain mid-way with
    // `read ECONNRESET`, rolling back the app being installed. Retry the transient ones.
    octokit.hook.wrap('request', (request, requestOptions) => RequestWithRetry(async () => request(requestOptions)));
    return octokit;
}

/** Delays between attempts for a transient GitHub failure; its length is the retry count. */
export const GITHUB_RETRY_DELAYS_MS: readonly number[] = [1000, 3000, 9000];

const TRANSIENT_NETWORK_CODES = new Set(['ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED', 'EPIPE', 'EAI_AGAIN', 'ENETUNREACH', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT']);

/**
 * True for a failure worth retrying: a network-level error (reset, timeout, DNS blip) or a
 * gateway status GitHub returns while it is briefly unavailable. Never a 4xx — those are
 * answers (not found, forbidden, rate limited) and retrying cannot change them.
 */
export function IsTransientGitHubError(error: unknown): boolean {
    const status = OctokitStatus(error);
    if (status === 502 || status === 503 || status === 504) return true;
    if (status !== undefined && status !== 500) return false;
    for (let e: unknown = error, depth = 0; e && typeof e === 'object' && depth < 4; depth++) {
        const code = (e as { code?: unknown }).code;
        if (typeof code === 'string' && TRANSIENT_NETWORK_CODES.has(code)) return true;
        const message = (e as { message?: unknown }).message;
        if (typeof message === 'string' && /ECONNRESET|ETIMEDOUT|socket hang up|other side closed|fetch failed/i.test(message)) return true;
        e = (e as { cause?: unknown }).cause;
    }
    return false;
}

/**
 * Runs a GitHub request, retrying transient failures with backoff.
 *
 * @param attempt - Issues the request once.
 * @param delaysMs - Wait before each retry; defaults to {@link GITHUB_RETRY_DELAYS_MS}.
 * @param sleep - Injected for tests.
 */
export async function RequestWithRetry<T>(
    attempt: () => Promise<T>,
    delaysMs: readonly number[] = GITHUB_RETRY_DELAYS_MS,
    sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<T> {
    for (let i = 0; ; i++) {
        try {
            return await attempt();
        } catch (error: unknown) {
            if (i >= delaysMs.length || !IsTransientGitHubError(error)) throw error;
            await sleep(delaysMs[i]);
        }
    }
}

/**
 * Extracts the HTTP status from an Octokit error (RequestError), if present.
 */
function OctokitStatus(error: unknown): number | undefined {
    if (error && typeof error === 'object' && 'status' in error) {
        const status = (error as { status?: unknown }).status;
        return typeof status === 'number' ? status : undefined;
    }
    return undefined;
}

/**
 * Error thrown when GitHub returns 403/429 (rate limit or access denied). A 403/429 must NOT
 * look identical to "this repo has no releases/tags", which silently resolves the wrong version
 * (or falls back to HEAD). Callers should surface this rather than treat it as empty (B36).
 */
export class GitHubAccessError extends Error {
    public readonly Status: number;
    constructor(status: number, message: string) {
        super(message);
        this.name = 'GitHubAccessError';
        this.Status = status;
    }
}

/**
 * Rethrows an Octokit error as a {@link GitHubAccessError} when it is a 403/429 (rate limit or
 * access denied), so the condition is surfaced instead of being swallowed into an empty list (B36).
 * A no-op for every other error — the caller still decides what to do (e.g. return []).
 */
function ThrowIfRateLimitedOrForbidden(error: unknown, context: string): void {
    const status = OctokitStatus(error);
    if (status === 403 || status === 429) {
        throw new GitHubAccessError(
            status,
            `GitHub API returned ${status} (rate limit or access denied) while ${context}. ` +
            `This is NOT the same as "no versions found" — check your GitHub token and rate limit.`,
        );
    }
}

/**
 * What a repository-visibility probe concluded.
 *
 * Three states rather than two, deliberately: a probe that itself failed has NOT established that
 * the repository is readable, and folding that into `Readable` would reintroduce, in a narrower
 * corner, exactly the misattribution this type exists to prevent.
 */
type RepoVisibility =
    | { State: 'Readable' }
    | { State: 'NotReadable' }
    | { State: 'Undetermined'; Reason: string };

/**
 * Asks GitHub whether the REPOSITORY itself is readable with the caller's credential.
 *
 * This is the only way to disambiguate a 404 on something inside a repo. GitHub returns 404 —
 * never 403 — for a private repository the caller cannot see, so "this ref/file is absent" and
 * "this repository is invisible to you" are indistinguishable on the inner call. Verified against
 * the live API (#4505): with no credential, `GET /repos/MemberJunction/bizapps-ats` 404s while the
 * same repo's existing tag `v6.0.0` also 404s; with a credential both return 200.
 *
 * Uses the SAME resolved credential as the call that failed — a probe made unauthenticated would
 * 404 on every private repo and report a missing credential to a caller who supplied one.
 */
async function ProbeRepoVisibility(
    repoUrl: string,
    parsed: { Owner: string; Repo: string },
    options: GitHubClientOptions
): Promise<RepoVisibility> {
    try {
        await CreateOctokit(repoUrl, options).repos.get({ owner: parsed.Owner, repo: parsed.Repo });
        return { State: 'Readable' };
    }
    catch (error: unknown) {
        if (OctokitStatus(error) === 404) {
            return { State: 'NotReadable' };
        }
        // Anything else (403/429 rate limit, network) leaves visibility genuinely unknown rather
        // than readable: the probe failed for a reason unrelated to whether the repo exists, so
        // treating that as confirmation would be a guess dressed up as a result.
        return { State: 'Undetermined', Reason: error instanceof Error ? error.message : String(error) };
    }
}

/**
 * How to configure a GitHub credential, shared by every message that tells a caller to go set one.
 * A single copy so the two messages that name it (the no-credential branch below, and
 * `DescribeNotFound`'s `Undetermined` case) cannot drift apart again — they already had once: A2
 * fixed this branch to also name the per-repo `openApps.github.tokens` map and left the other
 * message naming only the two older options.
 *
 * Ordered by how fast a reader can act, NOT by precedence: `GITHUB_TOKEN` leads because exporting an
 * env var is the fastest way to get unblocked. Within `mj.config.cjs`, `openApps.github.tokens` is
 * named before `openApps.github.token` because `ResolveToken` (below) checks the per-repo map first.
 *
 * The EFFECTIVE precedence does not simply reverse this list: `GITHUB_TOKEN` is listed first for
 * speed but resolves LAST, while the two `mj.config.cjs` options keep the same relative order in
 * both the string and in resolution. `buildGitHubOptions`
 * (packages/MJCLI/src/utils/open-app-context.ts) resolves `Token` as
 * `config.openApps?.github?.token ?? process.env.GITHUB_TOKEN`, so a configured `token` already beats
 * `GITHUB_TOKEN` before this module ever sees either one; `ResolveToken` then checks `TokenMap`
 * before `Token`. Highest wins first: `openApps.github.tokens` → `openApps.github.token` →
 * `GITHUB_TOKEN`. Don't "fix" the string above to match — its order is the right one for a remedy,
 * not a precedence table.
 */
const CONFIGURE_CREDENTIAL_REMEDY =
    'set GITHUB_TOKEN in the environment, or add the repo to openApps.github.tokens (or set openApps.github.token) in mj.config.cjs';

/**
 * The message for a repository GitHub will not show us. Names the remedy, and names the RIGHT one:
 * telling a caller who already supplied a token to supply a token sends them to check the one thing
 * they already did.
 */
function UnreadableRepoMessage(
    repoUrl: string,
    parsed: { Owner: string; Repo: string },
    options: GitHubClientOptions
): string {
    const target = `${parsed.Owner}/${parsed.Repo}`;
    const credential = ResolveCredential(repoUrl, options);
    if (!credential) {
        return `Cannot read ${target}. The repository is private or does not exist, and no GitHub credential was supplied — ${CONFIGURE_CREDENTIAL_REMEDY}, then retry.`;
    }
    // Naming the source matters because the sources shadow each other: a stale config token beats a
    // fresh GITHUB_TOKEN, and a reader who just exported one would otherwise assume it was used.
    const shadowsEnvironment = credential.FromConfig ? ' (mj.config.cjs tokens take precedence over GITHUB_TOKEN)' : '';
    return `Cannot read ${target}. The repository does not exist, or the GitHub token from ${credential.Source}${shadowsEnvironment} does not grant access to it. `
        + `Check the token is valid and: a classic token carries 'repo' scope; a fine-grained token lists ${target} under repository access with Contents: Read; `
        + `if the organization enforces SAML SSO, the token is authorized for it.`;
}

/**
 * Turns a 404 on something INSIDE a repository into the message that is actually true.
 *
 * Every caller reading a ref, a file or a directory gets a bare 404 for two very different reasons,
 * and guessing wrong sends the reader somewhere useless: #4505 reported `mj app install` telling a
 * maintainer a tag was missing — and pointing at the repo's /tags page — when the tag was there and
 * the real cause was that no credential had been supplied. Opening /tags while signed in then
 * *confirms* the wrong conclusion. Probing the repository is what separates the two cases, so it
 * happens here, once, instead of being re-derived at every call site.
 *
 * Not cached: this runs only after a 404, so a successful fetch never pays for it. Most callers stop
 * on that 404. The dependency walk does not when the dependency is already installed — it treats the
 * failed manifest fetch as a leaf and continues — so such an install pays one extra request per
 * unreadable installed dependency.
 *
 * @param describeMissingTarget - the message to use when the repository IS readable, i.e. when the
 *                                addressed thing really is absent. Lazy, so it is built only then.
 */
async function DescribeNotFound(
    repoUrl: string,
    parsed: { Owner: string; Repo: string },
    options: GitHubClientOptions,
    describeMissingTarget: () => string
): Promise<string> {
    const visibility = await ProbeRepoVisibility(repoUrl, parsed, options);
    switch (visibility.State) {
        case 'Readable':
            return describeMissingTarget();
        case 'NotReadable':
            return UnreadableRepoMessage(repoUrl, parsed, options);
        case 'Undetermined':
            // Lead with the doubt, not the missing-target message: Undetermined is likeliest a
            // rate limit on an UNAUTHENTICATED call — i.e. exactly the caller whose repo probably
            // is NOT readable. Leading with a confident "not found" (plus the /tags link some
            // callers' describeMissingTarget includes) invites a signed-in maintainer to check,
            // see the tag, and conclude the CLI was wrong — the misattribution #4505 reports. The
            // final clause is marked conditional ("if it is readable") rather than stated flatly,
            // since it is exactly the claim this branch could not verify.
            return `Could not confirm ${parsed.Owner}/${parsed.Repo} is readable: ${visibility.Reason}. `
                + `If it is private, a GitHub credential may be required — ${CONFIGURE_CREDENTIAL_REMEDY}. `
                + `If it is readable, then: ${describeMissingTarget()}`;
    }
}

/**
 * Reads the UTF-8 content of a single repo FILE via Octokit. Handles GitHub's
 * 1MB inline-content cap by falling back to the Git Blob API for larger files.
 * Throws on directories or a non-file response.
 */
async function FetchFileContent(octokit: Octokit, owner: string, repo: string, path: string, ref: string): Promise<string> {
    const { data } = await octokit.repos.getContent({ owner, repo, path, ref });
    if (Array.isArray(data) || data.type !== 'file') {
        throw new Error(`Expected a file at ${path}, but got a ${Array.isArray(data) ? 'directory' : data.type}`);
    }
    // Files <1MB carry inline base64 content; larger files come back with empty
    // content and must be read through the Git Blob API by SHA.
    if (data.content && data.content.length > 0) {
        return Buffer.from(data.content, data.encoding === 'base64' ? 'base64' : 'utf-8').toString('utf-8');
    }
    const blob = await octokit.git.getBlob({ owner, repo, file_sha: data.sha });
    return Buffer.from(blob.data.content, blob.data.encoding === 'base64' ? 'base64' : 'utf-8').toString('utf-8');
}

/**
 * A directory entry returned by the GitHub Contents API.
 */
interface RepoContentEntry {
    name: string;
    path: string;
    type: 'file' | 'dir' | 'submodule' | 'symlink';
    sha: string;
}

/**
 * Lists the entries of a repo DIRECTORY via Octokit. Throws if the path is a file.
 */
async function ListDirectory(octokit: Octokit, owner: string, repo: string, path: string, ref: string): Promise<RepoContentEntry[]> {
    const { data } = await octokit.repos.getContent({ owner, repo, path, ref });
    if (!Array.isArray(data)) {
        throw new Error(`Expected a directory at ${path}, but got a ${data.type}`);
    }
    return data.map(item => ({ name: item.name, path: item.path, type: item.type, sha: item.sha }));
}

/**
 * The git-tag namespace for a multi-app (subpath) app: the in-repo subpath with slashes
 * flattened to hyphens (`CRM/HubSpot` → `CRM-HubSpot`), so each app in a monorepo has its
 * own independent tag line (`CRM-HubSpot@1.2.0`). undefined for single-app repos (repo-wide `vX.Y.Z`).
 */
function ScopedTagPrefix(subpath: string | undefined): string | undefined {
    const s = SubpathOrUndefined(subpath);
    return s ? s.replace(/\//g, '-') : undefined;
}

/**
 * Every tag prefix a subpath app might REALLY be tagged under.
 *
 * The directory an app lives in is not its identity, and deriving the tag name from the directory
 * silently assumed it was. A monorepo that releases through changesets tags by PACKAGE name
 * (`@memberjunction/connector-pheedloop@1.4.6`), not by folder (`Events-PheedLoop@1.4.6`) — so for
 * every such app `GetLatestVersion` matched nothing, returned null, and `mj app upgrade` reported
 * 'Could not determine target version'. Installs hid it because a version-less install resolves to
 * HEAD and never consults a tag at all, which is why this only ever surfaced on the first upgrade.
 *
 * `appName` is the manifest's own `name` — the unscoped half of the published package — so the
 * pattern below accepts an optional `@scope/` in front of it. The folder form is kept as a
 * candidate so repos that genuinely tag that way are unaffected.
 */
function ScopedTagCandidates(subpath: string | undefined, appName?: string): string[] {
    const out: string[] = [];
    const folder = ScopedTagPrefix(subpath);
    if (folder) out.push(folder);
    const name = appName?.trim();
    if (name && name !== folder) out.push(name);
    return out;
}

/** Escapes a literal for embedding in a RegExp. */
function EscapeForRegExp(v: string): string {
    return v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Resolves the git ref to fetch at. With no version → 'HEAD'. With a version:
 * a subpath app uses its scoped tag `<prefix>@<version>`; a single-app repo uses `v<version>`.
 */
function ResolveRef(version: string | undefined, subpath?: string): string {
    if (!version) return 'HEAD';
    const v = version.replace(/^v/, '');
    const prefix = ScopedTagPrefix(subpath);
    return prefix ? `${prefix}@${v}` : `v${v}`;
}

/**
 * Composes the effective in-repo path from an optional app subpath and a relative
 * path, trimming stray slashes.
 */
function ComposeRepoPath(effectiveSubpath: string | undefined, relativePath: string): string {
    return [effectiveSubpath, TrimSlashes(relativePath)].filter(Boolean).join('/');
}

/**
 * Fetches the mj-app.json manifest from a GitHub repository at a specific tag.
 *
 * @param repoUrl - GitHub repository URL (may include an in-repo subpath for multi-app repos)
 * @param version - Tag/version to fetch (e.g., 'v1.2.0'). If not provided, fetches from default branch.
 * @param options - GitHub client options (auth token, etc.)
 * @param subpath - Optional in-repo directory the app lives under. When omitted, falls back
 *                  to any subpath embedded in `repoUrl`. Empty/undefined → manifest at repo root.
 * @returns The raw manifest JSON string or error details
 */
export async function FetchManifestFromGitHub(
    repoUrl: string,
    version: string | undefined,
    options: GitHubClientOptions,
    subpath?: string,
    appName?: string
): Promise<ManifestFetchResult> {
    const parsed = ParseGitHubUrl(repoUrl);
    if (!parsed) {
        return { Success: false, ErrorMessage: `Invalid GitHub URL: ${repoUrl}` };
    }

    const effectiveSubpath = SubpathOrUndefined(subpath ?? parsed.Subpath);
    // Prefer the tag that EXISTS over one composed from the folder name; fall back to the composed
    // form so single-app repos and repos that really do tag by folder are untouched.
    const ref = version
        ? (await FindVersionTagName(repoUrl, options, version, effectiveSubpath, appName))
            ?? ResolveRef(version, effectiveSubpath)
        : ResolveRef(version, effectiveSubpath);
    return FetchManifestAtResolvedRef(repoUrl, parsed, ref, options, effectiveSubpath);
}

/**
 * Fetches the `mj-app.json` manifest from a GitHub repository at an arbitrary git ref
 * (branch name such as `next`, tag name, or commit SHA) without applying semver tag prefixing.
 *
 * @param repoUrl - GitHub repository URL (may include an in-repo subpath for multi-app repos)
 * @param ref - Exact git ref to fetch at (e.g., `'next'`, `'feat/my-branch'`, `'abc1234'`)
 * @param options - GitHub client options (auth token, etc.)
 * @param subpath - Optional in-repo directory the app lives under
 * @returns The raw manifest JSON string or error details
 */
export async function FetchManifestAtRef(
    repoUrl: string,
    ref: string,
    options: GitHubClientOptions,
    subpath?: string
): Promise<ManifestFetchResult> {
    const parsed = ParseGitHubUrl(repoUrl);
    if (!parsed) {
        return { Success: false, ErrorMessage: `Invalid GitHub URL: ${repoUrl}` };
    }

    const trimmedRef = ref.trim();
    if (!trimmedRef) {
        return { Success: false, ErrorMessage: 'Git ref must not be empty' };
    }

    const effectiveSubpath = SubpathOrUndefined(subpath ?? parsed.Subpath);
    return FetchManifestAtResolvedRef(repoUrl, parsed, trimmedRef, options, effectiveSubpath);
}

async function FetchManifestAtResolvedRef(
    repoUrl: string,
    parsed: { Owner: string; Repo: string },
    ref: string,
    options: GitHubClientOptions,
    effectiveSubpath: string | undefined
): Promise<ManifestFetchResult> {
    const manifestPath = ComposeRepoPath(effectiveSubpath, 'mj-app.json');

    try {
        const content = await FetchFileContent(CreateOctokit(repoUrl, options), parsed.Owner, parsed.Repo, manifestPath, ref);
        return { Success: true, ManifestJSON: content };
    }
    catch (error: unknown) {
        if (OctokitStatus(error) === 404) {
            // The manifest may be absent, or the whole repo may be invisible to this credential —
            // and with no --version this is the FIRST call an install makes, so it is where a
            // private-repo install without a token actually lands.
            return {
                Success: false,
                ErrorMessage: await DescribeNotFound(repoUrl, parsed, options, () =>
                    `${manifestPath} not found in ${parsed.Owner}/${parsed.Repo} at ref ${ref}`),
            };
        }
        const message = error instanceof Error ? error.message : String(error);
        return { Success: false, ErrorMessage: `Failed to fetch manifest: ${message}` };
    }
}

/**
 * Lists available releases for a GitHub repository.
 *
 * Paginated: a repo with more than one page of releases would otherwise be silently
 * truncated at 100, so an app whose stable release has fallen past that boundary would
 * resolve as having no releases at all.
 *
 * @param repoUrl - GitHub repository URL
 * @param options - GitHub client options
 * @returns List of releases sorted by creation date (newest first)
 */
export async function ListGitHubReleases(
    repoUrl: string,
    options: GitHubClientOptions
): Promise<GitHubRelease[]> {
    const parsed = ParseGitHubUrl(repoUrl);
    if (!parsed) {
        return [];
    }

    try {
        // Memoized on the same (repo, token) key and TTL as the tag path. Pagination is required for
        // correctness — truncating at 100 hid the newest version entirely — but it made every call
        // cost one request per page, and both GetLatestVersion and ResolveVersionRange call this. A
        // page cap instead would reintroduce exactly the silent truncation the pagination removed.
        return await MemoizedFetch(releaseListCache, FetchCacheKey(repoUrl, parsed, options), async () => {
            const octokit = CreateOctokit(repoUrl, options);
            const data = await octokit.paginate(octokit.repos.listReleases, { owner: parsed.Owner, repo: parsed.Repo, per_page: 100 });
            return data.map(r => ({
                TagName: r.tag_name,
                PreRelease: r.prerelease,
                Draft: r.draft,
                CreatedAt: r.created_at
            }));
        });
    }
    catch (error: unknown) {
        // Surface a 403/429 (rate limit / access denied) instead of swallowing it into an empty
        // list, which would look identical to "no releases" and resolve the wrong version (B36).
        ThrowIfRateLimitedOrForbidden(error, 'listing releases');
        return [];
    }
}

/**
 * Downloads migration files from a GitHub repository to a local temp directory.
 *
 * @param repoUrl - GitHub repository URL (may include an in-repo subpath for multi-app repos)
 * @param version - Tag/version to download from
 * @param migrationsPath - Path within the repo (or app subpath) to the migrations directory (e.g., 'migrations/')
 * @param localDir - Local directory to save the files to
 * @param options - GitHub client options
 * @param subpath - Optional in-repo directory the app lives under. When set, the migrations
 *                  directory is resolved relative to it (`<subpath>/<migrationsPath>`).
 * @returns Download result with file list or error details
 */

/**
 * Every `.sql` file under `root`, with its path relative to `root` (#3858) — the same set skyway's
 * recursive glob applies locally, which is the whole point: what installs must be what runs.
 */
async function listSqlFilesRecursive(
    octokit: ReturnType<typeof CreateOctokit>,
    owner: string,
    repo: string,
    root: string,
    ref: string | undefined,
    currentDir?: string,
    depth = 0
): Promise<{ path: string; relativePath: string }[]> {
    if (depth > MAX_MIGRATION_DIRECTORY_DEPTH) {
        throw new Error(
            `Migration directory nesting exceeds ${MAX_MIGRATION_DIRECTORY_DEPTH} levels under '${root}' — `
            + `refusing to walk further. No real migration layout is this deep.`);
    }
    const items = await ListDirectory(octokit, owner, repo, currentDir ?? root, ref);
    const out: { path: string; relativePath: string }[] = [];
    for (const item of items) {
        if (item.type === 'file' && item.name.endsWith('.sql')) {
            // Relative to the ORIGINAL root, however deep — this is the on-disk path, so nested
            // structure survives and two same-named migrations in different subdirectories land in
            // different places instead of silently overwriting each other.
            out.push({ path: item.path, relativePath: TrimLeadingSlashes(item.path.slice(root.length)) });
        } else if (item.type === 'dir') {
            out.push(...await listSqlFilesRecursive(octokit, owner, repo, root, ref, item.path, depth + 1));
        }
    }
    return out;
}

/**
 * Checks whether a 512-byte tar block is all zeros (end-of-archive marker).
 */
function IsZeroBlock(block: Buffer): boolean {
    for (let i = 0; i < block.length; i++) {
        if (block[i] !== 0) return false;
    }
    return true;
}

/**
 * Reads a null-terminated UTF-8 string from a fixed-size tar header field.
 */
function ReadNullTerminatedString(buf: Buffer): string {
    const nulIdx = buf.indexOf(0);
    return buf.subarray(0, nulIdx >= 0 ? nulIdx : buf.length).toString('utf-8');
}

/**
 * Reads the entry path from a standard POSIX ustar 512-byte tar header (`prefix` + `name`).
 */
function ReadUstarPath(header: Buffer): string {
    const name = ReadNullTerminatedString(header.subarray(0, 100));
    const prefix = ReadNullTerminatedString(header.subarray(345, 500));
    return prefix ? `${prefix}/${name}` : name;
}

/**
 * Parses the 12-byte size field from a tar header (supports both standard octal and
 * GNU/POSIX base-256 binary encoding for large files).
 */
function ParseTarSize(sizeField: Buffer): number {
    if ((sizeField[0] & 0x80) !== 0) {
        let value = 0;
        for (let i = 1; i < sizeField.length; i++) {
            value = value * 256 + sizeField[i];
        }
        if (!Number.isSafeInteger(value) || value < 0) {
            throw new Error(`Corrupt tar archive: invalid binary entry size ${value}`);
        }
        return value;
    }
    const octal = ReadNullTerminatedString(sizeField).trim();
    if (!octal) return 0;
    if (!/^[0-7]+$/.test(octal)) {
        throw new Error(`Corrupt tar archive: invalid octal size '${octal}'`);
    }
    const parsed = parseInt(octal, 8);
    if (!Number.isSafeInteger(parsed) || parsed < 0) {
        throw new Error(`Corrupt tar archive: invalid entry size ${parsed}`);
    }
    return parsed;
}

/**
 * Parses a POSIX PAX extended header block (`<byte_length> <key>=<value>\n` records).
 */
function ParsePaxHeader(paxBuf: Buffer): { Path?: string; Size?: number } {
    const result: { Path?: string; Size?: number } = {};
    let pos = 0;
    while (pos < paxBuf.length) {
        const spaceIdx = paxBuf.indexOf(0x20, pos);
        if (spaceIdx < 0) {
            throw new Error('Corrupt tar archive: malformed PAX header record');
        }
        const recordLen = parseInt(paxBuf.subarray(pos, spaceIdx).toString('ascii'), 10);
        if (
            !Number.isFinite(recordLen)
            || recordLen <= spaceIdx - pos + 1
            || pos + recordLen > paxBuf.length
            || paxBuf[pos + recordLen - 1] !== 0x0a
        ) {
            throw new Error('Corrupt tar archive: malformed PAX header record');
        }
        const body = paxBuf.subarray(spaceIdx + 1, pos + recordLen - 1).toString('utf-8');
        const eqIdx = body.indexOf('=');
        if (eqIdx > 0) {
            const key = body.slice(0, eqIdx);
            const val = body.slice(eqIdx + 1);
            if (key === 'path') {
                result.Path = val;
            } else if (key === 'size') {
                const trimmedVal = val.trim();
                if (!/^\d+$/.test(trimmedVal)) {
                    throw new Error(`Corrupt tar archive: invalid PAX size '${val}'`);
                }
                const parsedSize = parseInt(trimmedVal, 10);
                if (!Number.isSafeInteger(parsedSize) || parsedSize < 0) {
                    throw new Error(`Corrupt tar archive: invalid PAX size ${parsedSize}`);
                }
                result.Size = parsedSize;
            }
        }
        pos += recordLen;
    }
    return result;
}

/**
 * Converts an Octokit `downloadTarballArchive` response payload into a Node.js `Buffer`.
 */
function ToTarballBuffer(data: unknown): Buffer {
    if (Buffer.isBuffer(data)) return data;
    if (data instanceof ArrayBuffer) return Buffer.from(data);
    if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    if (typeof data === 'string') return Buffer.from(data, 'binary');
    throw new Error('Unexpected tarball response data type from GitHub API');
}

/** Maximum decompressed tar stream size (4 GB) to bound decompression work against corrupt or hostile archives. */
const MAX_TAR_STREAM_BYTES = 4 * 1024 * 1024 * 1024;
/** Maximum total bytes written across extracted `.sql` files (512 MB) to bound disk usage during migration downloads. */
const MAX_EXTRACTED_SQL_BYTES = 512 * 1024 * 1024;
/** Maximum number of `.sql` file entries extracted from a single archive to bound file creation. */
const MAX_EXTRACTED_SQL_FILES = 10_000;
/** Maximum PAX or GNU long-path metadata block size (1 MB) to avoid unbounded header buffering. */
const MAX_TAR_METADATA_BYTES = 1024 * 1024;

/**
 * Ensures `dirPath` exists and records any newly created directories in creation order
 * so a failure rollback can remove only what was created.
 */
function EnsureDirTracked(dirPath: string, createdDirs: string[]): void {
    const missing: string[] = [];
    let current = dirPath;
    while (!existsSync(current)) {
        missing.push(current);
        const parent = dirname(current);
        if (parent === current) break;
        current = parent;
    }
    if (missing.length > 0) {
        mkdirSync(dirPath, { recursive: true });
        for (let i = missing.length - 1; i >= 0; i--) {
            createdDirs.push(missing[i]);
        }
    }
}

/**
 * Removes files and empty directories recorded during a partial download or extraction.
 */
function CleanupWrittenPaths(writtenFiles: Set<string>, createdDirs: string[]): void {
    for (const filePath of writtenFiles) {
        try {
            rmSync(filePath, { force: true });
        } catch {
            // Best-effort cleanup during failure rollback
        }
    }
    for (let i = createdDirs.length - 1; i >= 0; i--) {
        try {
            rmdirSync(createdDirs[i]);
        } catch {
            // Ignore non-empty or already-removed directories
        }
    }
    writtenFiles.clear();
    createdDirs.length = 0;
}

/**
 * Incremental tar parser that extracts `.sql` files under a target directory prefix
 * directly to disk without buffering the full uncompressed archive in memory.
 */
class TarSqlStreamExtractor {
    private readonly normalizedRoot: string;
    private readonly rootPrefix: string;
    private readonly localDir: string;
    private readonly extractedFiles: string[] = [];
    private readonly extractedFileSet = new Set<string>();
    private readonly writtenFilePaths = new Set<string>();
    private readonly createdDirPaths: string[] = [];

    private readonly headerBuf = Buffer.allocUnsafe(512);
    private headerFilled = 0;

    private mode: 'header' | 'metadata' | 'extract' | 'skip' | 'done' = 'header';
    private dataRemaining = 0;
    private paddingRemaining = 0;

    private metaKind: 'x' | 'L' | undefined;
    private metaBuf: Buffer | undefined;
    private metaOffset = 0;

    private activeFd: number | undefined;
    private activeRelativePath: string | undefined;

    private paxPathOverride: string | undefined;
    private paxSizeOverride: number | undefined;
    private gnuLongPathOverride: string | undefined;

    private totalStreamBytes = 0;
    private totalExtractedBytes = 0;
    private extractedEntryCount = 0;

    constructor(cleanPath: string, localDir: string) {
        this.normalizedRoot = TrimSlashes(cleanPath);
        this.rootPrefix = this.normalizedRoot ? `${this.normalizedRoot}/` : '';
        this.localDir = localDir;
    }

    public Write(chunk: Buffer): void {
        this.totalStreamBytes += chunk.length;
        if (this.totalStreamBytes > MAX_TAR_STREAM_BYTES) {
            throw new Error(`Tar archive exceeds maximum uncompressed size of ${MAX_TAR_STREAM_BYTES} bytes`);
        }

        let cursor = 0;
        while (cursor < chunk.length && this.mode !== 'done') {
            if (this.mode === 'header') {
                const take = Math.min(512 - this.headerFilled, chunk.length - cursor);
                chunk.copy(this.headerBuf, this.headerFilled, cursor, cursor + take);
                this.headerFilled += take;
                cursor += take;

                if (this.headerFilled === 512) {
                    this.headerFilled = 0;
                    this.processHeader();
                }
                continue;
            }

            if (this.mode === 'metadata') {
                const take = Math.min(this.dataRemaining, chunk.length - cursor);
                chunk.copy(this.metaBuf!, this.metaOffset, cursor, cursor + take);
                this.metaOffset += take;
                this.dataRemaining -= take;
                cursor += take;

                if (this.dataRemaining === 0) {
                    this.applyMetadata();
                    this.transitionAfterData();
                }
                continue;
            }

            if (this.mode === 'extract') {
                const take = Math.min(this.dataRemaining, chunk.length - cursor);
                this.writeAllSync(this.activeFd!, chunk, cursor, take);
                this.dataRemaining -= take;
                cursor += take;

                if (this.dataRemaining === 0) {
                    closeSync(this.activeFd!);
                    this.activeFd = undefined;
                    this.recordExtractedFile(this.activeRelativePath!);
                    this.activeRelativePath = undefined;
                    this.transitionAfterData();
                }
                continue;
            }

            if (this.mode === 'skip') {
                if (this.dataRemaining > 0) {
                    const take = Math.min(this.dataRemaining, chunk.length - cursor);
                    this.dataRemaining -= take;
                    cursor += take;
                    if (this.dataRemaining === 0 && this.paddingRemaining === 0) {
                        this.mode = 'header';
                    }
                } else {
                    const take = Math.min(this.paddingRemaining, chunk.length - cursor);
                    this.paddingRemaining -= take;
                    cursor += take;
                    if (this.paddingRemaining === 0) {
                        this.mode = 'header';
                    }
                }
            }
        }
    }

    public Finish(): string[] {
        if (this.mode !== 'done' && (this.dataRemaining > 0 || this.paddingRemaining > 0 || this.headerFilled > 0)) {
            throw new Error('Corrupt tar archive: entry extends past end of buffer');
        }
        if (
            this.paxPathOverride !== undefined
            || this.paxSizeOverride !== undefined
            || this.gnuLongPathOverride !== undefined
        ) {
            throw new Error('Corrupt tar archive: metadata header not followed by entry');
        }
        return this.extractedFiles;
    }

    public Dispose(): void {
        if (this.activeFd !== undefined) {
            try {
                closeSync(this.activeFd);
            } catch {
                // Ignore close error during cleanup
            }
            this.activeFd = undefined;
        }
    }

    /** Closes any open file handle and removes all files and subdirectories created by this extractor. */
    public Rollback(): void {
        this.Dispose();
        CleanupWrittenPaths(this.writtenFilePaths, this.createdDirPaths);
    }

    private writeAllSync(fd: number, chunk: Buffer, offset: number, length: number): void {
        let pos = offset;
        let remaining = length;
        while (remaining > 0) {
            const written = writeSync(fd, chunk, pos, remaining);
            if (written <= 0) {
                throw new Error('Failed to write extracted migration file data');
            }
            pos += written;
            remaining -= written;
        }
    }

    private recordExtractedFile(relativePath: string): void {
        if (!this.extractedFileSet.has(relativePath)) {
            this.extractedFileSet.add(relativePath);
            this.extractedFiles.push(relativePath);
        }
    }

    private transitionAfterData(): void {
        if (this.paddingRemaining > 0) {
            this.mode = 'skip';
        } else {
            this.mode = 'header';
        }
    }

    private applyMetadata(): void {
        if (this.metaKind === 'x') {
            const parsedPax = ParsePaxHeader(this.metaBuf!);
            if (parsedPax.Path !== undefined) this.paxPathOverride = parsedPax.Path;
            if (parsedPax.Size !== undefined) this.paxSizeOverride = parsedPax.Size;
        } else if (this.metaKind === 'L') {
            this.gnuLongPathOverride = ReadNullTerminatedString(this.metaBuf!);
        }
        this.metaBuf = undefined;
        this.metaKind = undefined;
        this.metaOffset = 0;
    }

    private processHeader(): void {
        if (IsZeroBlock(this.headerBuf)) {
            this.mode = 'done';
            return;
        }

        const typeFlagByte = this.headerBuf[156];
        const typeFlag = typeFlagByte === 0 ? '0' : String.fromCharCode(typeFlagByte);
        const headerSize = ParseTarSize(this.headerBuf.subarray(124, 136));

        if (typeFlag === 'x' || typeFlag === 'L') {
            if (headerSize > MAX_TAR_METADATA_BYTES) {
                throw new Error(`Corrupt tar archive: metadata entry exceeds ${MAX_TAR_METADATA_BYTES} bytes`);
            }
            const metaPadding = (512 - (headerSize % 512)) % 512;
            this.metaKind = typeFlag;
            this.metaBuf = Buffer.allocUnsafe(headerSize);
            this.metaOffset = 0;
            this.dataRemaining = headerSize;
            this.paddingRemaining = metaPadding;
            if (headerSize === 0) {
                this.applyMetadata();
                this.transitionAfterData();
            } else {
                this.mode = 'metadata';
            }
            return;
        }

        if (typeFlag === 'g' || typeFlag === 'K') {
            const metaPadding = (512 - (headerSize % 512)) % 512;
            this.startSkip(headerSize, metaPadding);
            return;
        }

        const entrySize = this.paxSizeOverride ?? headerSize;
        if (!Number.isSafeInteger(entrySize) || entrySize < 0) {
            throw new Error(`Corrupt tar archive: invalid entry size ${entrySize}`);
        }
        const padding = (512 - (entrySize % 512)) % 512;

        const rawEntryPath = this.paxPathOverride ?? this.gnuLongPathOverride ?? ReadUstarPath(this.headerBuf);
        this.paxPathOverride = undefined;
        this.paxSizeOverride = undefined;
        this.gnuLongPathOverride = undefined;

        if (typeFlag !== '0') {
            this.startSkip(entrySize, padding);
            return;
        }

        const firstSlash = rawEntryPath.indexOf('/');
        if (firstSlash < 0) {
            this.startSkip(entrySize, padding);
            return;
        }
        const repoRelativePath = rawEntryPath.slice(firstSlash + 1);
        if (!repoRelativePath.startsWith(this.rootPrefix) || !repoRelativePath.endsWith('.sql')) {
            this.startSkip(entrySize, padding);
            return;
        }

        const relativePath = TrimLeadingSlashes(repoRelativePath.slice(this.rootPrefix.length));
        if (!relativePath) {
            this.startSkip(entrySize, padding);
            return;
        }
        if (relativePath.includes('\0')) {
            throw new Error(`Refusing to extract migration path with null byte: '${relativePath}'`);
        }
        if (relativePath.includes('\\')) {
            throw new Error(`Refusing to extract migration path with backslash separator: '${relativePath}'`);
        }

        const segments = relativePath.split('/').filter(Boolean);
        if (segments.some(seg => seg === '..' || seg === '.')) {
            throw new Error(`Refusing to extract migration path with traversal segment: '${relativePath}'`);
        }

        const depth = segments.length - 1;
        if (depth > MAX_MIGRATION_DIRECTORY_DEPTH) {
            throw new Error(
                `Migration directory nesting exceeds ${MAX_MIGRATION_DIRECTORY_DEPTH} levels under '${this.normalizedRoot}' — `
                + `refusing to walk further. No real migration layout is this deep.`,
            );
        }

        if (this.extractedEntryCount >= MAX_EXTRACTED_SQL_FILES) {
            throw new Error(`Extracted migration files exceed maximum file count of ${MAX_EXTRACTED_SQL_FILES}`);
        }
        this.extractedEntryCount++;

        if (this.totalExtractedBytes + entrySize > MAX_EXTRACTED_SQL_BYTES) {
            throw new Error(`Extracted migration files exceed maximum total size of ${MAX_EXTRACTED_SQL_BYTES} bytes`);
        }
        this.totalExtractedBytes += entrySize;

        const target = join(this.localDir, ...segments);
        const targetDir = dirname(target);
        EnsureDirTracked(targetDir, this.createdDirPaths);
        this.writtenFilePaths.add(target);

        if (entrySize === 0) {
            writeFileSync(target, Buffer.alloc(0));
            this.recordExtractedFile(segments.join('/'));
            this.startSkip(0, padding);
            return;
        }

        this.activeFd = openSync(target, 'w');
        this.activeRelativePath = segments.join('/');
        this.dataRemaining = entrySize;
        this.paddingRemaining = padding;
        this.mode = 'extract';
    }

    private startSkip(dataBytes: number, paddingBytes: number): void {
        this.dataRemaining = dataBytes;
        this.paddingRemaining = paddingBytes;
        this.mode = (dataBytes > 0 || paddingBytes > 0) ? 'skip' : 'header';
    }
}

/**
 * Extracts all `.sql` files under `cleanPath` from a `.tar.gz` repository archive buffer
 * and writes them into `localDir`, preserving subdirectory structure relative to `cleanPath`.
 *
 * GitHub tarballs wrap all files in a single top-level `<owner>-<repo>-<sha>/` directory,
 * which is stripped before matching against `cleanPath`.
 *
 * @deprecated Use {@link ExtractSqlFilesFromTarGzStreaming} instead. Synchronous extraction
 * decompresses the full archive into memory and is limited to 512 MB of uncompressed tar data.
 */
export function ExtractSqlFilesFromTarGz(
    tarGzBuffer: Buffer,
    cleanPath: string,
    localDir: string,
): string[] {
    const tarBuffer = gunzipSync(tarGzBuffer, { maxOutputLength: MAX_EXTRACTED_SQL_BYTES });
    const extractor = new TarSqlStreamExtractor(cleanPath, localDir);
    try {
        extractor.Write(tarBuffer);
        return extractor.Finish();
    } catch (err) {
        extractor.Rollback();
        throw err;
    } finally {
        extractor.Dispose();
    }
}

/**
 * Streams decompression of a `.tar.gz` repository archive buffer and extracts all `.sql` files
 * under `cleanPath` directly to disk, avoiding buffering the full uncompressed tarball in memory.
 */
export async function ExtractSqlFilesFromTarGzStreaming(
    tarGzBuffer: Buffer,
    cleanPath: string,
    localDir: string,
): Promise<string[]> {
    const extractor = new TarSqlStreamExtractor(cleanPath, localDir);
    const gunzip = createGunzip();

    return new Promise<string[]>((resolve, reject) => {
        let settled = false;
        const fail = (err: unknown): void => {
            if (settled) return;
            settled = true;
            extractor.Rollback();
            gunzip.destroy();
            reject(err);
        };

        gunzip.on('data', (chunk: Buffer) => {
            if (settled) return;
            try {
                extractor.Write(chunk);
            } catch (err) {
                fail(err);
            }
        });

        gunzip.on('end', () => {
            if (settled) return;
            try {
                const files = extractor.Finish();
                settled = true;
                extractor.Dispose();
                resolve(files);
            } catch (err) {
                fail(err);
            }
        });

        gunzip.on('error', fail);
        gunzip.end(tarGzBuffer);
    });
}

/**
 * Downloads an app's `.sql` migrations from the repo at the ref its version is tagged under.
 *
 * `appName` is the manifest's own `name`, for the same reason the manifest fetch needs it: a
 * package-tagged monorepo publishes `@memberjunction/connector-pheedloop@1.4.6`, never the folder
 * form `Events-PheedLoop@1.4.6`, and unlike the manifest fetch this call ALWAYS has a version
 * (`manifest.version` is required by the manifest schema) — so it never falls back to HEAD and the
 * composed folder ref 404s on every install, upgrade and teardown of such an app.
 */
export async function DownloadMigrations(
    repoUrl: string,
    version: string | undefined,
    migrationsPath: string,
    localDir: string,
    options: GitHubClientOptions,
    subpath?: string,
    appName?: string
): Promise<MigrationDownloadResult> {
    const parsed = ParseGitHubUrl(repoUrl);
    if (!parsed) {
        return { Success: false, ErrorMessage: `Invalid GitHub URL: ${repoUrl}` };
    }

    const effectiveSubpath = SubpathOrUndefined(subpath ?? parsed.Subpath);
    // Prefer the tag that EXISTS over one composed from the folder name; fall back to the composed
    // form so single-app repos and repos that really do tag by folder are untouched.
    const ref = version
        ? (await FindVersionTagName(repoUrl, options, version, effectiveSubpath, appName))
            ?? ResolveRef(version, effectiveSubpath)
        : ResolveRef(version, effectiveSubpath);
    return DownloadMigrationsAtResolvedRef(repoUrl, parsed, ref, migrationsPath, localDir, options, effectiveSubpath);
}

/**
 * Downloads an app's `.sql` migrations from a GitHub repository at an arbitrary git ref
 * (branch name such as `next`, tag name, or commit SHA) without applying semver tag prefixing.
 */
export async function DownloadMigrationsAtRef(
    repoUrl: string,
    ref: string,
    migrationsPath: string,
    localDir: string,
    options: GitHubClientOptions,
    subpath?: string
): Promise<MigrationDownloadResult> {
    const parsed = ParseGitHubUrl(repoUrl);
    if (!parsed) {
        return { Success: false, ErrorMessage: `Invalid GitHub URL: ${repoUrl}` };
    }

    const trimmedRef = ref.trim();
    if (!trimmedRef) {
        return { Success: false, ErrorMessage: 'Git ref must not be empty' };
    }

    const effectiveSubpath = SubpathOrUndefined(subpath ?? parsed.Subpath);
    return DownloadMigrationsAtResolvedRef(repoUrl, parsed, trimmedRef, migrationsPath, localDir, options, effectiveSubpath);
}

async function DownloadMigrationsAtResolvedRef(
    repoUrl: string,
    parsed: { Owner: string; Repo: string },
    ref: string,
    migrationsPath: string,
    localDir: string,
    options: GitHubClientOptions,
    effectiveSubpath: string | undefined
): Promise<MigrationDownloadResult> {
    const cleanPath = ComposeRepoPath(effectiveSubpath, migrationsPath);
    const octokit = CreateOctokit(repoUrl, options);

    const writtenFiles = new Set<string>();
    const createdDirs: string[] = [];

    try {
        let downloadedFiles: string[];
        const canDownloadTarball = typeof (octokit.repos as { downloadTarballArchive?: unknown }).downloadTarballArchive === 'function';

        if (canDownloadTarball) {
            // Single-tarball download: fetches the entire repo@ref archive in ONE HTTP call and
            // extracts all `.sql` files under `cleanPath` locally. Avoids 60+ per-file Contents/Blob
            // API calls (which hit unauthenticated rate limits and fail on >30-95 MB seed SQL files).
            const tarGzBuffer = await FetchRepoTarball(octokit, repoUrl, parsed, ref, options);
            downloadedFiles = await ExtractSqlFilesFromTarGzStreaming(tarGzBuffer, cleanPath, localDir);
        } else {
            // Fallback for test harnesses that stub only `octokit.repos.getContent`.
            const sqlFiles = await listSqlFilesRecursive(octokit, parsed.Owner, parsed.Repo, cleanPath, ref);
            downloadedFiles = [];
            for (const file of sqlFiles) {
                const content = await FetchFileContent(octokit, parsed.Owner, parsed.Repo, file.path, ref);
                const target = join(localDir, file.relativePath);
                EnsureDirTracked(dirname(target), createdDirs);
                writtenFiles.add(target);
                writeFileSync(target, content, 'utf-8');
                downloadedFiles.push(file.relativePath);
            }
        }

        if (downloadedFiles.length === 0) {
            // ZERO FILES IS A FAILURE (#3858). This function is only called because a manifest
            // declared migrations; an app that says it has migrations and ships none is a defect.
            return {
                Success: false,
                NotFound: true,
                ErrorMessage: `No .sql files found under '${cleanPath}' (ref: ${ref ?? 'default branch'}). `
                    + `The manifest declares a migrations directory, so an empty download is a defect — `
                    + `check 'migrations.directory' in mj-app.json and that the ref's tree contains it.`,
            };
        }

        return { Success: true, LocalPath: localDir, Files: downloadedFiles };
    }
    catch (error: unknown) {
        CleanupWrittenPaths(writtenFiles, createdDirs);
        const message = error instanceof Error ? error.message : String(error);
        if (OctokitStatus(error) === 404) {
            // `repoUrl` is the manifest's declared repository, which may differ from the install
            // source that already proved readable — so a 404 here can still be an unreadable repo.
            return {
                Success: false,
                NotFound: true,
                ErrorMessage: await DescribeNotFound(repoUrl, parsed, options, () =>
                    `Failed to download migrations: ${message} (${cleanPath} in ${parsed.Owner}/${parsed.Repo} at ref ${ref ?? 'default branch'})`),
            };
        }
        return { Success: false, ErrorMessage: `Failed to download migrations: ${message}` };
    }
}

/**
 * The message for a repository whose latest version could not be resolved ({@link GetLatestVersion}
 * returned null).
 *
 * The release and tag listings turn a 404 into an empty list, and GitHub answers 404 for a private
 * repository the caller cannot see — so "no versions" and "cannot read this repository" look the
 * same to GetLatestVersion. This tells them apart with the same probe {@link DescribeNotFound} uses.
 *
 * @param repoUrl - GitHub repository URL (an in-repo subpath is allowed)
 * @param options - GitHub client options; the probe uses the same credential the listings used
 * @param subpath - Optional in-repo app path, named in the message when the repository is readable
 */
export async function DescribeUnresolvedVersion(
    repoUrl: string,
    options: GitHubClientOptions,
    subpath?: string
): Promise<string> {
    const parsed = ParseGitHubUrl(repoUrl);
    if (!parsed) {
        return `Invalid GitHub URL: ${repoUrl}`;
    }
    const where = subpath ? `${parsed.Owner}/${parsed.Repo} (${subpath})` : `${parsed.Owner}/${parsed.Repo}`;
    return DescribeNotFound(repoUrl, parsed, options, () =>
        `Could not determine target version: no version tags or releases found in ${where}`);
}

/**
 * Fetches the latest release version for a repository.
 * Falls back to listing tags if no GitHub Releases exist (common for repos
 * that only push semver tags without creating formal releases).
 *
 * @param repoUrl - GitHub repository URL
 * @param options - GitHub client options
 * @returns The latest non-prerelease version string, or null if none found
 */
export async function GetLatestVersion(
    repoUrl: string,
    options: GitHubClientOptions,
    subpath?: string,
    appName?: string
): Promise<string | null> {
    // For a multi-app (subpath) app, versions live in per-connector scoped tags, not repo-wide
    // releases — go straight to the scoped tag line.
    if (ScopedTagCandidates(subpath ?? ParseGitHubUrl(repoUrl)?.Subpath, appName).length === 0) {
        const releases = await ListGitHubReleases(repoUrl, options);
        // GitHub returns releases newest-CREATED first, which is not newest-VERSION first: a patch
        // backported to an older line after a major ships is the most recent release but the lower
        // version, and `find` would offer it as the upgrade target. Order by semver precedence
        // instead — but ONLY across tag names that really are repo-wide versions. A scoped release
        // name (`@scope/pkg@1.3.0`) is not one; running the comparator over those reshuffles
        // meaningless values into a different meaningless answer.
        //
        // When NOTHING here is a repo-wide version, this path has no answer to give and must say
        // so. Returning the first scoped release instead hands back a string that is not a version
        // at all (`@memberjunction/connector-nimble-ams@1.3.2`), which can never equal the app's
        // installed version — so it reads as a permanent "update available" pointing at a target
        // `mj app upgrade` would then act on. Falling through to the tag path is the honest
        // outcome: for a repo-wide app that path matches only `v?<semver>` tags and correctly
        // resolves to null when a repo tags nothing repo-wide.
        // Normalize to the semver CORE, not the tag text. Returning the tag verbatim let build
        // metadata through (`v1.2.3+build.7` → `'1.2.3+build.7'`), which can never equal an installed
        // `1.2.3` and so reads as a permanent "update available".
        //
        // Prereleases are excluded by the version STRING, not only by GitHub's `prerelease` flag. The
        // flag is a checkbox a maintainer can forget: tag `v2.1.0-rc.1`, leave the box unticked, and
        // a release-guarded-by-boolean path offers a release candidate as the upgrade target for an
        // installed app — the exact outcome this stable preference exists to prevent. Guarding on both
        // also makes the two paths below agree, which they previously did not.
        const versioned = releases
            .filter(r => !r.PreRelease && !r.Draft)
            .map(r => SemverCore(r.TagName))
            .filter((v): v is string => v !== null);
        const stable = versioned.filter(v => semver.prerelease(v) === null);
        const candidates = stable.length > 0 ? stable : versioned;
        if (candidates.length > 0) {
            return candidates.sort(semver.rcompare)[0];
        }
    }

    const tags = await ListGitHubTags(repoUrl, options, subpath, appName);
    if (tags.length > 0) {
        // Same stable preference as the releases path above: never offer a prerelease as the version
        // an installed app should upgrade to, unless nothing stable is tagged at all.
        const stableTag = tags.find(t => !IsPrereleaseVersion(t));
        return (stableTag ?? tags[0]).replace(/^v/, '');
    }

    return null;
}

/**
 * Lists semver tags for a GitHub repository, sorted by version descending.
 * Only returns tags matching the `v{major}.{minor}.{patch}` pattern (optionally with a
 * prerelease suffix), or `<subpath>@{major}.{minor}.{patch}` in a multi-app repo.
 *
 * Two constraints of that pattern are worth stating, because they are load-bearing rather than
 * incidental: a prerelease identifier may NOT contain a hyphen (`-rc.1` matches, `-rc-1` does not),
 * and build metadata is rejected outright (`v1.2.3+build.7` is not a tag this returns). The second
 * is why only the RELEASES path could ever surface a `+build` string as a version — this path cannot
 * produce one.
 *
 * Returns the tag TEXT as matched (`v1.0.7`), not a normalized core: `ValidateGitHubTag` and
 * external callers depend on that shape. Only the ordering is semver-derived.
 *
 * Paginated: GitHub returns tags in its own order (not semver order), so truncating at the
 * first 100 could hide the newest version entirely in a repo that tags many apps.
 *
 * @param repoUrl - GitHub repository URL
 * @param options - GitHub client options
 * @returns Sorted tag names (e.g., ['v1.0.7', 'v1.0.6', ...])
 */
/**
 * The tag name a given version is REALLY published under, or null if nothing matches.
 *
 * `ResolveRef` builds a ref by string-concatenation from the folder name, which is a guess. For a
 * package-tagged monorepo that guess is wrong in the same way the version lookup was wrong, so
 * fixing only the lookup would move the failure from "could not determine target version" to a 404
 * on a ref that never existed. This asks the repo instead.
 *
 * Returns the FULL tag name (`@memberjunction/connector-pheedloop@1.4.6`), which is what the git
 * ref actually is.
 */
export async function FindVersionTagName(
    repoUrl: string,
    options: GitHubClientOptions,
    version: string,
    subpath?: string,
    appName?: string
): Promise<string | null> {
    const parsed = ParseGitHubUrl(repoUrl);
    if (!parsed) return null;
    const candidates = ScopedTagCandidates(subpath ?? parsed.Subpath, appName);
    if (candidates.length === 0) return null;
    const want = version.replace(/^v/, '');
    const pattern = new RegExp(
        `^(?:@[^/]+/)?(?:${candidates.map(EscapeForRegExp).join('|')})@(.+)$`
    );
    try {
        for (const name of await FetchRepoTagNames(repoUrl, parsed, options)) {
            const m = name.match(pattern);
            if (m && m[1].replace(/^v/, '') === want) return name;
        }
        return null;
    }
    catch (error: unknown) {
        // Same rule as the tag listing: a rate limit must not read as "no such tag".
        ThrowIfRateLimitedOrForbidden(error, 'resolving version tag');
        return null;
    }
}

export async function ListGitHubTags(
    repoUrl: string,
    options: GitHubClientOptions,
    subpath?: string,
    appName?: string
): Promise<string[]> {
    const parsed = ParseGitHubUrl(repoUrl);
    if (!parsed) {
        return [];
    }

    const candidates = ScopedTagCandidates(subpath ?? parsed.Subpath, appName);
    const prefix = candidates.length > 0 ? candidates[0] : undefined;
    // A multi-app repo is one whose app lives in a folder; only there does a repo-wide `v` tag belong
    // to nobody in particular. A single-app repo keeps its repo-wide `v<semver>` tags even when the
    // caller passes the app's name (which makes `prefix` truthy) — otherwise it resolves zero versions.
    const isMultiAppRepo = ScopedTagPrefix(subpath ?? parsed.Subpath) !== undefined;
    // Named to avoid shadowing the imported `semver` library below. Kept as a regex rather than
    // delegating to `semver.valid` because this also has to LOCATE the version inside a scoped tag
    // (`<prefix>@1.2.3`); `SemverCore` then normalizes whatever it captures.
    const SEMVER_PATTERN = '\\d+\\.\\d+\\.\\d+(-[a-zA-Z0-9]+(\\.[a-zA-Z0-9]+)*)?';
    // Multi-app repo: match this connector's scoped tags `<prefix>@<semver>` and return the versions.
    // Single-app repo: match repo-wide `v<semver>` tags as before.
    // `(?:@[^/]+/)?` tolerates the npm scope the real tag carries
    // (`@memberjunction/connector-pheedloop@1.4.6`) without the caller having to know it — the
    // scope is a publishing detail, the app's own name is the identity.
    const scopedPattern = prefix
        ? new RegExp(`^(?:@[^/]+/)?(?:${candidates.map(EscapeForRegExp).join('|')})@(${SEMVER_PATTERN})$`)
        : null;
    const repoWidePattern = isMultiAppRepo ? null : new RegExp(`^(v?${SEMVER_PATTERN})$`);
    const matchVersion = (name: string): string | undefined =>
        (scopedPattern ? name.match(scopedPattern)?.[1] : undefined) ?? (repoWidePattern ? name.match(repoWidePattern)?.[1] : undefined);

    try {
        // Returns the matched TAG TEXT (`v1.0.7`), unchanged from before — callers and
        // `ValidateGitHubTag` rely on that shape. Only the ORDER changes: sorting goes through the
        // normalized core, because `semver.rcompare` throws on anything it cannot parse. Tags whose
        // core will not parse are dropped rather than left to poison the sort, which is what the old
        // NaN-returning comparator did.
        return (await FetchRepoTagNames(repoUrl, parsed, options))
            .map(name => matchVersion(name))
            .filter((v): v is string => v != null)
            .map(tag => ({ Tag: tag, Core: SemverCore(tag) }))
            .filter((t): t is { Tag: string; Core: string } => t.Core !== null)
            .sort((a, b) => semver.rcompare(a.Core, b.Core))
            .map(t => t.Tag);
    }
    catch (error: unknown) {
        // Surface a 403/429 (rate limit / access denied) instead of swallowing it into an empty
        // list, which would look identical to "no tags" and resolve the wrong version (B36).
        ThrowIfRateLimitedOrForbidden(error, 'listing tags');
        return [];
    }
}

/**
 * How long a fetched tag list stays reusable. Deliberately short: this exists to collapse the
 * redundant fetches inside ONE sweep, not to act as a durable cache. A newly pushed tag becomes
 * visible within this window, so a long-lived process cannot pin a stale answer.
 */
const TAG_CACHE_TTL_MS = 60_000;

/** One memoized paginated fetch: the in-flight promise plus when it stops being reusable. */
type FetchCacheEntry<T> = { ExpiresAt: number; Value: Promise<T> };

/**
 * Cached tag-name fetches, keyed by repository AND resolved token.
 *
 * Holds the IN-FLIGHT PROMISE, not the settled array. Caching the resolved value only collapses
 * requests for a caller that awaits between apps: `mj app check-updates` happens to be a sequential
 * `for…of`, so it saw the full benefit, but a `Promise.all` sweep starts every fetch before any has
 * resolved and got no benefit at all — measured as 18 HTTP calls against 2. That left the saving
 * contingent on a loop shape in a package this one does not own, with no test that would fail if it
 * changed. Sharing the promise makes it hold either way.
 */
const tagListCache = new Map<string, FetchCacheEntry<string[]>>();

/**
 * Cached release fetches, same keying and lifetime as {@link tagListCache}.
 *
 * `ListGitHubReleases` is fully paginated, so without this a single-app repo with 2,000 releases
 * costs 20 sequential requests on EVERY `GetLatestVersion` call — against an unauthenticated budget
 * of 60/hour. `ResolveVersionRange` calls it too, once per version-range resolution. Pagination
 * fixed the correctness problem (silent truncation at 100) and created this cost one; memoizing is
 * the other half. Capping pages instead would reintroduce the truncation the pagination removed.
 */
const releaseListCache = new Map<string, FetchCacheEntry<GitHubRelease[]>>();

/**
 * Cached tarball buffers keyed by `(owner/repo, token, ref)`. Bounded to 2 entries so
 * multiple `DownloadMigrations` calls during the same operation (e.g. `migrations/` +
 * `migrations-teardown/` or `ExtractDeclaredApplicationIds` + `HandleTeardown`) share
 * a single tarball HTTP download without holding old tarballs in memory.
 */
const tarballCache = new Map<string, FetchCacheEntry<Buffer>>();
const TARBALL_CACHE_MAX_ENTRIES = 2;

/**
 * Upper bound on distinct (repo, token) pairs held per cache.
 *
 * The caches are only swept on write, so without a bound they grow for the life of the process —
 * and each key embeds a token, which is not something to retain indefinitely. Generous relative to
 * any real sweep (an install set is single- or low-double-digit apps), so eviction is a backstop
 * rather than something a normal run reaches.
 */
const FETCH_CACHE_MAX_ENTRIES = 64;

/**
 * Drops every cached tag, release, and tarball entry. Exported for tests and for any caller that
 * has just pushed a tag or published a release and needs the next lookup to reflect it immediately.
 *
 * Named for tags because that is what it originally cleared; it clears all caches, because a "clear"
 * that left stale releases or tarballs behind would be a trap.
 */
export function ClearGitHubTagCache(): void {
    tagListCache.clear();
    releaseListCache.clear();
    tarballCache.clear();
}

/**
 * Downloads (or returns a recently cached) repository tarball `.tar.gz` buffer for `owner/repo` at `ref`.
 */
async function FetchRepoTarball(
    octokit: Octokit,
    repoUrl: string,
    parsed: { Owner: string; Repo: string },
    ref: string,
    options: GitHubClientOptions,
): Promise<Buffer> {
    const cacheKey = `${FetchCacheKey(repoUrl, parsed, options)}\u0000${ref}`;
    const now = Date.now();

    const cached = tarballCache.get(cacheKey);
    if (cached && cached.ExpiresAt > now) {
        return await cached.Value;
    }

    for (const [key, entry] of tarballCache) {
        if (entry.ExpiresAt <= now) tarballCache.delete(key);
    }
    while (tarballCache.size >= TARBALL_CACHE_MAX_ENTRIES) {
        const oldest = tarballCache.keys().next();
        if (oldest.done) break;
        tarballCache.delete(oldest.value);
    }

    const inFlight = (async (): Promise<Buffer> => {
        const response = await octokit.repos.downloadTarballArchive({
            owner: parsed.Owner,
            repo: parsed.Repo,
            ref,
        });
        return ToTarballBuffer(response.data);
    })();

    tarballCache.set(cacheKey, { ExpiresAt: now + TAG_CACHE_TTL_MS, Value: inFlight });
    inFlight.catch(() => { tarballCache.delete(cacheKey); });

    return await inFlight;
}

/**
 * Returns the cached fetch for `cacheKey`, or starts one and caches it.
 *
 * Shared by the tag and release paths so the promise-sharing, rejection handling and eviction rules
 * cannot drift apart between them.
 *
 * @returns A COPY of the resolved array — the cached promise is shared by every joiner, so handing
 *   back the same array would let one caller's in-place sort corrupt what the others see.
 */
async function MemoizedFetch<T>(
    cache: Map<string, FetchCacheEntry<T[]>>,
    cacheKey: string,
    fetcher: () => Promise<T[]>
): Promise<T[]> {
    const now = Date.now();

    const cached = cache.get(cacheKey);
    if (cached && cached.ExpiresAt > now) {
        return [...(await cached.Value)];
    }

    // Evict expired entries, then the oldest, until within the bound. Map iterates in insertion
    // order, so the first keys are the oldest.
    for (const [key, entry] of cache) {
        if (entry.ExpiresAt <= now) cache.delete(key);
    }
    while (cache.size >= FETCH_CACHE_MAX_ENTRIES) {
        const oldest = cache.keys().next();
        if (oldest.done) break;
        cache.delete(oldest.value);
    }

    const inFlight = fetcher();
    // Published BEFORE anything awaits it, so concurrent callers join this fetch instead of each
    // starting their own. A rejection is deleted rather than left to be replayed for the rest of the
    // TTL: a rate-limited or forbidden call must still surface through
    // ThrowIfRateLimitedOrForbidden on the next attempt.
    cache.set(cacheKey, { ExpiresAt: now + TAG_CACHE_TTL_MS, Value: inFlight });
    inFlight.catch(() => { cache.delete(cacheKey); });

    return [...(await inFlight)];
}

/** The full identity of a fetch: the repository plus the token it would be made with. */
function FetchCacheKey(repoUrl: string, parsed: { Owner: string; Repo: string }, options: GitHubClientOptions): string {
    // NUL as the delimiter: it cannot appear in an owner, a repo name or a token, so the two halves
    // can never be confused for one another. Written as the ESCAPE rather than a literal byte — a raw
    // NUL in the source makes the whole file read as binary to grep, `file`, code search and diff
    // viewers, which hides it from exactly the tools a reviewer uses.
    return `${parsed.Owner}/${parsed.Repo}\u0000${ResolveToken(repoUrl, options) ?? ''}`;
}

/**
 * Fetches every page of a repository's tag names, reusing a recent result for the same repository.
 *
 * The filtering above is per-app (each app matches its own `<prefix>@<semver>` line) but the fetch
 * is per-REPOSITORY, so a sweep like `mj app check-updates` over several apps that share one repo
 * was paying for the full paginated walk once per app. Against `MemberJunction/Integrations` — 9
 * installed apps, 4 pages of tags — that measured 36 HTTP requests where 4 suffice, and the cost
 * grows with the repo's tag count on every release.
 *
 * The key includes the RESOLVED token, not just the repository: a list fetched with a token that
 * can see a private repository must never be served to a caller who did not supply that token.
 * Only successful fetches are stored, so a rate-limited or forbidden call is never cached and
 * still surfaces through {@link ThrowIfRateLimitedOrForbidden} on the next attempt.
 */
async function FetchRepoTagNames(
    repoUrl: string,
    parsed: { Owner: string; Repo: string },
    options: GitHubClientOptions
): Promise<string[]> {
    return MemoizedFetch(tagListCache, FetchCacheKey(repoUrl, parsed, options), async () => {
        const octokit = CreateOctokit(repoUrl, options);
        const data = await octokit.paginate(octokit.repos.listTags, { owner: parsed.Owner, repo: parsed.Repo, per_page: 100 });
        return data.map(t => t.name);
    });
}

/**
 * Validates that a specific version tag exists in a GitHub repository.
 *
 * @param repoUrl - GitHub repository URL
 * @param version - Version to check (e.g., '1.0.7' — will be normalized to 'v1.0.7')
 * @param options - GitHub client options
 * @returns Whether the tag exists, with an error message if not
 */
export async function ValidateGitHubTag(
    repoUrl: string,
    version: string,
    options: GitHubClientOptions,
    subpath?: string,
    appName?: string
): Promise<{ Exists: boolean; ErrorMessage?: string }> {
    const parsed = ParseGitHubUrl(repoUrl);
    if (!parsed) {
        return { Exists: false, ErrorMessage: `Invalid GitHub URL: ${repoUrl}` };
    }

    // Multi-app repo: scoped tag `<prefix>@<version>`; single-app repo: `v<version>`.
    const tag = (await FindVersionTagName(repoUrl, options, version, subpath ?? parsed.Subpath, appName))
        ?? ResolveRef(version, subpath ?? parsed.Subpath);

    try {
        await CreateOctokit(repoUrl, options).git.getRef({ owner: parsed.Owner, repo: parsed.Repo, ref: `tags/${tag}` });
        return { Exists: true };
    }
    catch (error: unknown) {
        if (OctokitStatus(error) === 404) {
            // A 404 here may be the tag OR the whole repository — DescribeNotFound tells them apart.
            return {
                Exists: false,
                ErrorMessage: await DescribeNotFound(repoUrl, parsed, options, () =>
                    `Tag '${tag}' not found in ${parsed.Owner}/${parsed.Repo}. Available versions can be checked at https://github.com/${parsed.Owner}/${parsed.Repo}/tags`),
            };
        }
        const message = error instanceof Error ? error.message : String(error);
        return { Exists: false, ErrorMessage: `Failed to validate tag '${tag}': ${message}` };
    }
}

/**
 * Validates that an arbitrary git ref (branch name such as `next`, tag name, or commit SHA)
 * exists in a GitHub repository.
 *
 * Resolution order:
 * 1. Branch lookup (`repos.getBranch` — single call for the common `--ref next` case)
 * 2. If 404, probe repository visibility so private/missing repos report the real auth issue
 *    with `RepoReadable: false` instead of falsely claiming the ref is missing.
 * 3. When the repository IS readable: check exact tag (`git.getRef('tags/<ref>')`) and,
 *    for commit-SHA-shaped refs or `HEAD`, check commit (`repos.getCommit`).
 *
 * Throws {@link GitHubAccessError} on 403/429 rate-limit/access-denied responses so callers
 * never mistake a rate limit for a missing branch.
 */
export async function ValidateGitHubRef(
    repoUrl: string,
    ref: string,
    options: GitHubClientOptions
): Promise<GitRefValidationResult> {
    const parsed = ParseGitHubUrl(repoUrl);
    if (!parsed) {
        return { Exists: false, RepoReadable: false, ErrorMessage: `Invalid GitHub URL: ${repoUrl}` };
    }

    const trimmedRef = ref.trim();
    if (!trimmedRef || /\s/.test(trimmedRef)) {
        return { Exists: false, RepoReadable: false, ErrorMessage: `Invalid git ref: '${ref}'` };
    }

    const octokit = CreateOctokit(repoUrl, options);
    const hasGetBranch = typeof octokit.repos.getBranch === 'function';

    // 1. Check branch first (most common case: `--ref next`, `--ref feat/foo`)
    try {
        if (hasGetBranch) {
            const branchRes = await octokit.repos.getBranch({ owner: parsed.Owner, repo: parsed.Repo, branch: trimmedRef });
            return { Exists: true, CommitSha: branchRes.data?.commit?.sha };
        }
        const headRes = await octokit.git.getRef({ owner: parsed.Owner, repo: parsed.Repo, ref: `heads/${trimmedRef}` });
        return { Exists: true, CommitSha: headRes.data?.object?.sha };
    }
    catch (error: unknown) {
        ThrowIfRateLimitedOrForbidden(error, `validating ref '${trimmedRef}'`);
        if (OctokitStatus(error) !== 404) {
            const message = error instanceof Error ? error.message : String(error);
            return { Exists: false, RepoReadable: false, ErrorMessage: `Failed to validate ref '${trimmedRef}': ${message}` };
        }
    }

    // 2. Disambiguate 404: private/missing repo vs. ref absent in a readable repo
    const visibility = await ProbeRepoVisibility(repoUrl, parsed, options);
    if (visibility.State === 'NotReadable') {
        return { Exists: false, RepoReadable: false, ErrorMessage: UnreadableRepoMessage(repoUrl, parsed, options) };
    }
    if (visibility.State === 'Undetermined') {
        return {
            Exists: false,
            RepoReadable: false,
            ErrorMessage: `Could not confirm ${parsed.Owner}/${parsed.Repo} is readable: ${visibility.Reason}. `
                + `If it is private, a GitHub credential may be required — ${CONFIGURE_CREDENTIAL_REMEDY}. `
                + `If it is readable, then: Git ref '${trimmedRef}' was not found in ${parsed.Owner}/${parsed.Repo}.`,
        };
    }

    // 3a. Check exact tag name (e.g. `--ref v1.2.0` or `--ref CRM-HubSpot@1.2.0`)
    try {
        const tagRes = await octokit.git.getRef({ owner: parsed.Owner, repo: parsed.Repo, ref: `tags/${trimmedRef}` });
        return { Exists: true, CommitSha: tagRes.data?.object?.sha };
    }
    catch (error: unknown) {
        ThrowIfRateLimitedOrForbidden(error, `validating tag ref '${trimmedRef}'`);
        if (OctokitStatus(error) !== 404) {
            const message = error instanceof Error ? error.message : String(error);
            return { Exists: false, RepoReadable: true, ErrorMessage: `Failed to validate ref '${trimmedRef}': ${message}` };
        }
    }

    // 3b. Check commit SHA or HEAD
    const looksLikeCommitOrHead = trimmedRef === 'HEAD' || /^[0-9a-f]{7,40}$/i.test(trimmedRef);
    const hasGetCommit = typeof octokit.repos.getCommit === 'function';
    if (looksLikeCommitOrHead && hasGetCommit) {
        try {
            const commitRes = await octokit.repos.getCommit({ owner: parsed.Owner, repo: parsed.Repo, ref: trimmedRef });
            return { Exists: true, CommitSha: commitRes.data?.sha };
        }
        catch (error: unknown) {
            ThrowIfRateLimitedOrForbidden(error, `validating commit ref '${trimmedRef}'`);
            const status = OctokitStatus(error);
            if (status !== 404 && status !== 422) {
                const message = error instanceof Error ? error.message : String(error);
                return { Exists: false, RepoReadable: true, ErrorMessage: `Failed to validate commit ref '${trimmedRef}': ${message}` };
            }
        }
    }

    return {
        Exists: false,
        RepoReadable: true,
        ErrorMessage: `Git ref '${trimmedRef}' not found in ${parsed.Owner}/${parsed.Repo} (checked branches, tags, and commits). `
            + `Check available branches at https://github.com/${parsed.Owner}/${parsed.Repo}/branches`,
    };
}

/**
 * The semver core of a tag name, or `null` when the tag is not itself a version.
 *
 * This is the single normalization point for every version string this module returns or sorts, and
 * it is deliberately `semver.valid` rather than a local regex:
 *
 *  - It strips a leading `v` AND build metadata, returning the canonical core. That matters: a
 *    release tagged `v1.2.3+build.7` used to come back verbatim, and `'1.2.3+build.7'` can never
 *    equal an installed `1.2.3`, so it read as a permanent "update available" pointing at a target
 *    `mj app upgrade` would then act on.
 *  - It rejects anything that merely CONTAINS a version. A scoped release name such as
 *    `@memberjunction/connector-wild-apricot@1.3.0` is not a repo-wide version, and ordering those
 *    by semver precedence produces an ordering with no meaning (the `-` inside `wild-apricot` reads
 *    as a prerelease delimiter).
 *
 * `semver` is already a dependency of this package and already imported by
 * `install/install-orchestrator.ts`, which uses this same `valid()`-filter-then-compare shape.
 */
function SemverCore(tagName: string): string | null {
    return semver.valid(tagName, { loose: false }) ?? semver.valid(tagName.replace(/^v/, ''));
}

/**
 * True when a version string carries a prerelease suffix (e.g. `1.2.0-beta.1`).
 *
 * Total by construction: an unparseable string has no prerelease, so it is not one. `semver.compare`
 * throws on invalid input, which is why every sort in this module filters through {@link SemverCore}
 * first rather than relying on the comparator to be forgiving.
 */
export function IsPrereleaseVersion(version: string): boolean {
    const core = SemverCore(version);
    return core !== null && semver.prerelease(core) !== null;
}
