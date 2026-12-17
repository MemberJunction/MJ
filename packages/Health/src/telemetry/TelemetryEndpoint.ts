/** Optional environment variable that sets the telemetry receiver address in place of the config row. */
export const TELEMETRY_ENDPOINT_ENV = 'MJ_TELEMETRY_ENDPOINT_URL';

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/**
 * The receiver address, trimmed, when it may receive telemetry: an https URL, or an http URL whose
 * host is localhost, 127.0.0.1 or ::1. Throws for any other address.
 */
export function AssertTelemetryEndpointURL(url: string): string {
    const trimmed = url.trim();
    let parsed: URL;
    try {
        parsed = new URL(trimmed);
    } catch {
        throw new Error(`The telemetry address '${trimmed}' is not a URL; it must be an https URL.`);
    }
    if (parsed.protocol === 'https:') return trimmed;
    if (parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) return trimmed;
    throw new Error(`The telemetry address '${trimmed}' must be an https URL; http is allowed only for localhost, 127.0.0.1 or ::1.`);
}

/** The receiver address to use: the environment variable when it is set, else the address on the config row. */
export function EffectiveTelemetryEndpointURL(rowURL: string, env: Readonly<Record<string, string | undefined>>): string {
    const fromEnv = env[TELEMETRY_ENDPOINT_ENV]?.trim();
    return fromEnv ? fromEnv : rowURL;
}
