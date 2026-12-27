/**
 * File access for the lanes: the test files, the not-scriptable list and the lane state files.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isRegressionTestFile } from '../../scripts/lib/test-names.cjs';
import { AppsOfTags } from './plan.mjs';

const TESTS_ROOT = 'metadata-optional/regression-test/tests';
const TESTS_DIR = `${TESTS_ROOT}/regression`;
const SUITE_FILE = 'metadata-optional/regression-test/test-suites/.regression-suite.json';
const SUITE_MEMBER_PREFIX = '@lookup:MJ: Tests.Name=';
const NOT_SCRIPTABLE_FILE = 'metadata-optional/regression-test/not-scriptable.json';
const LANES_DIR = 'docker/regression/test-results/lanes';

function readJson(path) {
    return JSON.parse(readFileSync(path, 'utf8'));
}

function readSuiteMembershipStatus(repoRoot) {
    const suitePath = join(repoRoot, SUITE_FILE);
    if (!existsSync(suitePath)) return new Map();
    const suite = readJson(suitePath);
    const members = suite?.relatedEntities?.['MJ: Test Suite Tests'];
    if (!Array.isArray(members)) return new Map();
    const map = new Map();
    for (const member of members) {
        const testId = String(member?.fields?.TestID ?? '');
        if (!testId.startsWith(SUITE_MEMBER_PREFIX)) continue;
        const name = testId.slice(SUITE_MEMBER_PREFIX.length);
        const status = member?.fields?.Status ?? 'Active';
        const rawConfig = member?.fields?.Configuration;
        let skipReason;
        if (rawConfig && typeof rawConfig === 'object') {
            skipReason = rawConfig.skipReason;
        } else if (typeof rawConfig === 'string') {
            try {
                skipReason = JSON.parse(rawConfig)?.skipReason;
            } catch {
                // ignore malformed JSON
            }
        }
        map.set(name, { SuiteStatus: status, SkipReason: typeof skipReason === 'string' ? skipReason : undefined });
    }
    return map;
}

/**
 * Returns `{ Name, HasScript, Path, ScriptPath, Apps, SuiteStatus, SkipReason }` for each
 * regression test file, in file name order. `ScriptPath` is the script file that the test refers
 * to, when it has one. `Apps` holds the names of the Open Apps the test needs.
 */
export function ReadTests(repoRoot) {
    const dir = join(repoRoot, TESTS_DIR);
    const membership = readSuiteMembershipStatus(repoRoot);
    return readdirSync(dir)
        .filter(isRegressionTestFile)
        .sort()
        .map((file) => {
            const fields = readJson(join(dir, file)).fields;
            const reference = fields.Configuration?.ReplayScript;
            const scriptPath = typeof reference === 'string' && reference.startsWith('@file:')
                ? join(repoRoot, TESTS_ROOT, reference.slice('@file:'.length))
                : undefined;
            const member = membership.get(fields.Name);
            return {
                Name: fields.Name,
                HasScript: Boolean(reference),
                Path: join(dir, file),
                ScriptPath: scriptPath,
                Apps: AppsOfTags(fields.Tags),
                SuiteStatus: member?.SuiteStatus ?? 'Active',
                ...(member?.SkipReason ? { SkipReason: member.SkipReason } : {}),
            };
        });
}

/** The path of a script file from its reference (relative to the tests folder). */
export function ScriptPath(repoRoot, ref) {
    return join(repoRoot, TESTS_ROOT, ref);
}

/** Reads a JSON file, or returns undefined when it does not exist. */
export function ReadJsonIfExists(path) {
    return path && existsSync(path) ? readJson(path) : undefined;
}

/** Reads a file of JSON lines. */
export function ReadJsonLines(path) {
    return readFileSync(path, 'utf8').split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line));
}

export function ReadText(path) {
    return readFileSync(path, 'utf8');
}

export function WriteText(path, text) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
}

export function WriteJson(path, value) {
    WriteText(path, `${JSON.stringify(value, null, 2)}\n`);
}

export function RemoveFile(path) {
    rmSync(path, { force: true });
}

/** Writes the not-scriptable list. */
export function WriteNotScriptable(repoRoot, list) {
    WriteJson(join(repoRoot, NOT_SCRIPTABLE_FILE), list);
}

/** Returns the not-scriptable list (test name → `{ reason, since }`), empty when the file does not exist. */
export function ReadNotScriptable(repoRoot) {
    const path = join(repoRoot, NOT_SCRIPTABLE_FILE);
    return existsSync(path) ? readJson(path) : {};
}

/**
 * The status of each Open App in the stack, from the file the stack install writes. Undefined
 * when the file does not exist: the stack then holds every app of its list.
 */
export function ReadAppsStatus(path) {
    return path && existsSync(path) ? readJson(path) : undefined;
}

/** The MJ version of the checkout. */
export function ReadAppVersion(repoRoot) {
    return readJson(join(repoRoot, 'packages/MJCore/package.json')).version;
}

/** The folder of one lane run. */
export function LaneDir(repoRoot, runId) {
    return join(repoRoot, LANES_DIR, runId);
}

export function ReadState(repoRoot, runId, file) {
    return readJson(join(LaneDir(repoRoot, runId), file));
}

export function WriteState(repoRoot, runId, file, value) {
    const path = join(LaneDir(repoRoot, runId), file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
    return path;
}
