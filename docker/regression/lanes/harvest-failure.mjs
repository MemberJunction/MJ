#!/usr/bin/env node
/**
 * Builds the failure package of one test that failed two times in an LLM lane run. No model.
 *
 *   node harvest-failure.mjs --repo <root> --run <llm lane run id> --test "<test name>"
 *
 * Reads the lane folder (llm-lane.json, the run logs, sessions.json) and the two run folders.
 * Writes test-results/lanes/<run id>/failures/<T number>/. The diagnostic bundle and the
 * `diag/` files are already there when the lane could make them.
 * Environment: COMPOSE_PROJECT_NAME names the stack whose MJAPI log is read.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { BrowserErrors, BuildIssue, FirstError, HealthWindow, MissingDriverClasses, ScreenshotFolder, StepsMarkdown, TestSummary } from './lib/package.mjs';
import { ReadResults } from './lib/results.mjs';
import { LaneDir, ReadJsonIfExists, ReadTests, ReadText, WriteJson, WriteText } from './lib/files.mjs';

const { values } = parseArgs({ options: { repo: { type: 'string' }, run: { type: 'string' }, test: { type: 'string' } } });
if (!values.repo || !values.run || !values.test) {
    console.error('usage: harvest-failure.mjs --repo <root> --run <llm lane run id> --test "<test name>"');
    process.exit(2);
}

const laneDir = LaneDir(values.repo, values.run);
const lane = ReadJsonIfExists(join(laneDir, 'llm-lane.json'));
if (!lane) throw new Error(`No llm-lane.json in ${laneDir}`);
const testEntry = ReadTests(values.repo).find((t) => t.Name === values.test);
if (!testEntry) throw new Error(`No test named "${values.test}"`);
const test = TestSummary(ReadJsonIfExists(testEntry.Path));
const packageDir = join(laneDir, 'failures', test.number);

/** The facts of one run of the test: its folder, its result and its step data. */
function readRun(label, resultsPath, logFile) {
    if (!resultsPath || !existsSync(resultsPath)) return undefined;
    const runDir = dirname(resultsPath);
    const suite = ReadJsonIfExists(resultsPath);
    const raw = (suite.testResults ?? []).find((t) => t.testName === test.name);
    if (!raw) return undefined;
    const stepsDir = join(runDir, 'screenshots', ScreenshotFolder(test.name));
    return {
        label,
        runDir,
        stepsDir,
        logPath: join(laneDir, logFile),
        startedAt: raw.startedAt,
        completedAt: raw.completedAt,
        reason: ReadResults(suite).find((r) => r.Name === test.name)?.Reason ?? 'passed',
        steps: ReadJsonIfExists(join(stepsDir, 'steps.json')) ?? [],
    };
}

function copyScreenshots(run, folder) {
    if (!existsSync(run.stepsDir)) return 0;
    const target = join(packageDir, 'screenshots', folder);
    mkdirSync(target, { recursive: true });
    const images = readdirSync(run.stepsDir).filter((f) => f.endsWith('.png'));
    for (const image of images) copyFileSync(join(run.stepsDir, image), join(target, image));
    return images.length;
}

/** The MJAPI log lines of the stack between two times, or a line that says why there are none. */
function serverLog(from, to) {
    const project = process.env.COMPOSE_PROJECT_NAME || 'mj-regression';
    try {
        const id = execFileSync('docker', ['ps', '-q', '--filter', `label=com.docker.compose.project=${project}`, '--filter', 'label=com.docker.compose.service=mjapi'], { encoding: 'utf8' }).trim();
        if (!id) return `No MJAPI container found for the stack ${project}.\n`;
        return execFileSync('docker', ['logs', '--timestamps', '--since', from, '--until', to, id], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 });
    } catch (error) {
        return `The MJAPI log could not be read: ${error.message}\n`;
    }
}

/** The built Explorer files of the stack that hold the name of a driver class. */
function explorerBundleCheck(driverClass) {
    const project = process.env.COMPOSE_PROJECT_NAME || 'mj-regression';
    try {
        const id = execFileSync('docker', ['ps', '-q', '--filter', `label=com.docker.compose.project=${project}`, '--filter', 'label=com.docker.compose.service=mjexplorer'], { encoding: 'utf8' }).trim();
        if (!id) return { DriverClass: driverClass, Error: `no MJ Explorer container found for the stack ${project}` };
        const found = execFileSync('docker', ['exec', id, 'sh', '-c', `cd /usr/share/nginx/html && grep -l -F -- "${driverClass}" *.js || true`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
        return { DriverClass: driverClass, Files: found.split('\n').filter(Boolean) };
    } catch (error) {
        return { DriverClass: driverClass, Error: error.message.split('\n')[0] };
    }
}

function bundleFacts() {
    const session = ReadJsonIfExists(join(laneDir, 'sessions.json'))?.sessions?.find((s) => s.name === test.name);
    if (!existsSync(join(packageDir, 'bundle.mjdiag'))) {
        return { present: false, reason: session?.error ?? 'no diagnostics session ran for this test' };
    }
    const inspect = ReadJsonIfExists(join(packageDir, 'diag', 'inspect.json'));
    return { present: true, findings: inspect?.findings ?? [] };
}

function filesOf(dir, prefix = '') {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory() ? [`${prefix}${entry.name}/`] : [`${prefix}${entry.name}`]).sort();
}

const runs = [
    readRun('Run 1', lane.runs?.first, 'llm-run1.log'),
    readRun('Run 2', lane.runs?.retry, 'llm-run2.log'),
].filter(Boolean);
if (runs.length === 0) throw new Error(`No result for "${test.name}" in the runs of ${values.run}`);
const last = runs[runs.length - 1];

mkdirSync(packageDir, { recursive: true });
WriteJson(join(packageDir, 'test.json'), test);
WriteText(join(packageDir, 'steps.md'), [`# Steps of ${test.name}`, '', ...runs.map((run) => StepsMarkdown(run.label, run.steps))].join('\n'));
runs.forEach((run, index) => copyScreenshots(run, `run${index + 1}`));

const browserErrors = BrowserErrors(existsSync(last.logPath) ? ReadText(last.logPath) : '', test.number);
WriteJson(join(packageDir, 'browser-errors.json'), browserErrors);

const log = serverLog(last.startedAt, last.completedAt);
WriteText(join(packageDir, 'server.log'), log);
WriteJson(join(packageDir, 'health.json'), HealthWindow(ReadJsonIfExists(join(last.runDir, 'diagnostics.json')) ?? {}, last.startedAt, last.completedAt));

const bundle = bundleFacts();
const stack = ReadJsonIfExists(join(laneDir, 'stack.json'));
if (stack) WriteJson(join(packageDir, 'stack.json'), stack);
const explorerBundle = MissingDriverClasses(browserErrors).map(explorerBundleCheck);
if (explorerBundle.length > 0) WriteJson(join(packageDir, 'explorer-bundle.json'), explorerBundle);
WriteText(join(packageDir, 'issue.md'), '');
WriteText(join(packageDir, 'issue.md'), BuildIssue({
    test,
    version: { commit: lane.commit, appVersion: lane.appVersion, runId: lane.runId },
    runs: runs.map((run) => ({ label: run.label, reason: run.reason, steps: run.steps.length })),
    firstError: FirstError(browserErrors, log.split('\n'), bundle.findings ?? []),
    browserErrors,
    bundle,
    stack,
    explorerBundle,
    files: filesOf(packageDir),
}));
console.log(`Failure package: ${packageDir}`);
