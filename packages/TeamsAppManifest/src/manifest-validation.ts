/**
 * @module @memberjunction/teams-app-manifest
 * @description Checks manifest options against the rules of the Teams manifest schema v1.30.
 */

import type { TeamsAppManifestOptions, TeamsAppScope } from './manifest-types.js';

/** Schema v1.30 `name.short` maxLength. */
export const MAX_SHORT_NAME_LENGTH = 30;
/** Schema v1.30 `name.full` maxLength. */
export const MAX_FULL_NAME_LENGTH = 100;
/** Schema v1.30 `description.short` maxLength. */
export const MAX_SHORT_DESCRIPTION_LENGTH = 80;
/** Schema v1.30 `description.full` maxLength. */
export const MAX_FULL_DESCRIPTION_LENGTH = 4000;
/** Schema v1.30 `developer.name` maxLength. */
export const MAX_DEVELOPER_NAME_LENGTH = 32;

/** Schema v1.30 `semver` definition: MAJOR.MINOR.PATCH with no pre-release part. */
const SEMVER_PATTERN = /^([0-9]|[1-9]+[0-9]*)\.([0-9]|[1-9]+[0-9]*)\.([0-9]|[1-9]+[0-9]*)$/;
const GUID_PATTERN = /^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$/;
const HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;
const HTTP_URL_PATTERN = /^https?:\/\/\S+$/i;
const KNOWN_SCOPES: readonly TeamsAppScope[] = ['personal', 'team', 'groupChat'];

/**
 * Checks the options against the schema rules that the builder can break.
 * @throws Error that lists every problem found.
 */
export function ValidateTeamsAppManifestOptions(options: TeamsAppManifestOptions): void {
    const problems = [
        ...identityProblems(options),
        ...textProblems(options),
        ...urlProblems(options),
        ...scopeProblems(options.Scopes),
        ...singleAgentProblems(options),
    ];
    if (problems.length > 0) {
        throw new Error(`The Teams app manifest options are not valid:\n- ${problems.join('\n- ')}`);
    }
}

function identityProblems(options: TeamsAppManifestOptions): string[] {
    const problems: string[] = [];
    if (!SEMVER_PATTERN.test(options.AppVersion)) {
        problems.push(`The app version "${options.AppVersion}" must be MAJOR.MINOR.PATCH, for example 1.0.0.`);
    }
    if (!GUID_PATTERN.test(options.BotAppId)) {
        problems.push(`The bot app ID "${options.BotAppId}" must be a GUID.`);
    }
    if (options.AppId !== undefined && !GUID_PATTERN.test(options.AppId)) {
        problems.push(`The app ID "${options.AppId}" must be a GUID.`);
    }
    if (options.AccentColor !== undefined && !HEX_COLOR_PATTERN.test(options.AccentColor)) {
        problems.push(`The accent color "${options.AccentColor}" must be #RRGGBB.`);
    }
    return problems;
}

function textProblems(options: TeamsAppManifestOptions): string[] {
    const fields: [string, string, number][] = [
        ['short name', options.ShortName, MAX_SHORT_NAME_LENGTH],
        ['full name', options.FullName, MAX_FULL_NAME_LENGTH],
        ['short description', options.ShortDescription, MAX_SHORT_DESCRIPTION_LENGTH],
        ['full description', options.FullDescription, MAX_FULL_DESCRIPTION_LENGTH],
        ['developer name', options.DeveloperName, MAX_DEVELOPER_NAME_LENGTH],
    ];
    const problems: string[] = [];
    for (const [label, value, maxLength] of fields) {
        if (!value.trim()) {
            problems.push(`The ${label} must not be empty.`);
        } else if (value.length > maxLength) {
            problems.push(`The ${label} has ${value.length} characters; Teams allows at most ${maxLength}.`);
        }
    }
    return problems;
}

function urlProblems(options: TeamsAppManifestOptions): string[] {
    const fields: [string, string][] = [
        ['website URL', options.WebsiteUrl],
        ['privacy URL', options.PrivacyUrl],
        ['terms of use URL', options.TermsOfUseUrl],
    ];
    return fields
        .filter(([, value]) => !HTTP_URL_PATTERN.test(value))
        .map(([label, value]) => `The ${label} "${value}" must start with https:// or http://.`);
}

function singleAgentProblems(options: TeamsAppManifestOptions): string[] {
    return options.ForSingleAgent && options.Agents.length > 0
        ? ['A single-agent app has no agent commands, so give no agents.']
        : [];
}

function scopeProblems(scopes: TeamsAppScope[] | undefined): string[] {
    if (scopes === undefined) {
        return [];
    }
    if (scopes.length === 0) {
        return ['Give at least one scope: personal, team or groupChat.'];
    }
    const unknown = scopes.filter((scope) => !KNOWN_SCOPES.includes(scope));
    const problems = unknown.map((scope) => `The scope "${scope}" is not one of: ${KNOWN_SCOPES.join(', ')}.`);
    if (new Set(scopes).size !== scopes.length) {
        problems.push('Each scope must appear only once.');
    }
    return problems;
}
