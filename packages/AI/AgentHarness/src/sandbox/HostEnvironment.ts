/**
 * Builds the environment a HOST-SIDE process is spawned with.
 *
 * ## Why this exists
 *
 * Several places in this package spawn a process on the MJAPI host: the local provider spawns the
 * harness itself, and the Docker provider spawns the `docker` CLI. In every case the default —
 * Node's `spawn()` with no `env` option — hands the child MJAPI's ENTIRE `process.env`: database
 * credentials, vendor API keys, signing secrets. A control CLI has no business holding any of
 * that, and for the local harness it is exactly the over-granting the credential model exists to
 * prevent.
 *
 * Every host spawn site goes through {@link BuildHostEnvironment} with an explicit allowlist.
 */

/**
 * What a locally-spawned harness inherits before granted credentials are layered on top.
 *
 * `HOME` and `XDG_CONFIG_HOME` are on the list so local CLI harnesses can find their own login
 * state (e.g. `~/.claude`) in "true local" subscription mode.
 */
export const LOCAL_HARNESS_ENV_ALLOWLIST: readonly string[] = [
    'PATH',
    'HOME',
    'USER',
    'LOGNAME',
    'SHELL',
    'TMPDIR',
    'LANG',
    'TERM',
    'XDG_CONFIG_HOME',
];

/**
 * What the `docker` CLI needs to find and talk to its daemon, and nothing else.
 */
export const DOCKER_CLI_ENV_ALLOWLIST: readonly string[] = [
    'PATH',
    'HOME',
    'XDG_RUNTIME_DIR',
    'DOCKER_HOST',
    'DOCKER_CONTEXT',
    'DOCKER_CONFIG',
    'DOCKER_CERT_PATH',
    'DOCKER_TLS_VERIFY',
    'SystemRoot',
    'WINDIR',
];

/**
 * Copies only the allowlisted variables that are actually set.
 *
 * Pure (takes the source as a parameter) so the allowlists can be tested without touching the real
 * `process.env`.
 */
export function BuildHostEnvironment(
    allowlist: readonly string[],
    source: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
    const env: Record<string, string> = {};
    for (const name of allowlist) {
        const value = source[name];
        if (value !== undefined) {
            env[name] = value;
        }
    }
    return env;
}

/** The shape every environment variable name must have to be safely placed in a process env. */
const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** True when `name` is a legal environment variable name (no `=`, no whitespace, no leading digit). */
export function IsValidEnvName(name: string): boolean {
    return ENV_NAME_PATTERN.test(name);
}
