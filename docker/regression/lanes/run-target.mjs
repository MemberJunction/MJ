#!/usr/bin/env node
/**
 * Helper of run-target.sh.
 *
 *   plan    --repo <dir> --target next|edge|lts   prints: ref, project, strict, on one line
 *   overlay --repo <dir> --target <t>             prints the compose file with the host ports
 *   record  --out <file> --target <t> --ref <r> --commit <c> --project <p>
 *           [--script-run <id>] [--script-exit <n>] [--llm-exit <n>]   writes the record of a run
 *   collect --target <t> --out <dir> [--source <dir>] [--since YYYYMMDD-HHMM] [--exit <n>]
 *           copies the newest run record of the target and the results it names into <dir>/<t>/.
 *           The default source is ${REGRESSION_TARGETS_DIR:-~/.cache/mj-regression-targets}/<t>.
 *           --since skips older records; --exit is the exit code that run-target.sh gave.
 *   summary --dir <dir> [--run-id <id>] [--repo <owner/repo>] [--artifact-name <name>]
 *           prints the Markdown summary of the collected targets.
 *   report  --dir <dir> [--out <index.html>] [--json-out <report.json>] [--run-id <id>] [--repo <owner/repo>] [--artifact-name <name>]
 *           writes the self-contained HTML dashboard (default <dir>/index.html) and machine-readable report.json.
 *   apply-scripts --repo <dir> --dir <target-dir> [--out-body <file>] [--run-url <url>]
 *           applies LLM lane script updates from a collected target folder to a repository checkout.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { ApplyCollectedScripts } from './lib/apply-scripts.mjs';
import { PortsOverlay, TargetPlan } from './lib/target.mjs';
import { CollectTarget, ReadCollected } from './lib/collect.mjs';
import { ReadReportData, RenderReportHtml } from './lib/report-html.mjs';
import { SummaryMarkdown } from './lib/summary.mjs';

const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
        repo: { type: 'string' }, target: { type: 'string' }, out: { type: 'string' }, ref: { type: 'string' },
        commit: { type: 'string' }, project: { type: 'string' }, 'script-run': { type: 'string' },
        'script-exit': { type: 'string' }, 'llm-exit': { type: 'string' },
        source: { type: 'string' }, since: { type: 'string' }, exit: { type: 'string' }, dir: { type: 'string' },
        'out-body': { type: 'string' }, 'run-url': { type: 'string' },
        'json-out': { type: 'string' }, 'run-id': { type: 'string' }, 'artifact-name': { type: 'string' },
    },
});

function gitLines(repo, args) {
    return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).split('\n').map((line) => line.trim()).filter(Boolean);
}

function planOf(repo, target) {
    return TargetPlan(target, {
        Tags: gitLines(repo, ['tag', '-l', 'v*-edge.*']),
        Branches: gitLines(repo, ['branch', '-r', '--format=%(refname:short)']),
    });
}

function exitCode(text) {
    return text === undefined || text === '' ? null : Number(text);
}

function required(...names) {
    const missing = names.filter((name) => !values[name]);
    if (missing.length > 0) throw new Error(`${positionals[0]} needs ${missing.map((name) => `--${name}`).join(', ')}`);
}

function collect() {
    required('target', 'out');
    const targetsDir = process.env.REGRESSION_TARGETS_DIR || join(homedir(), '.cache', 'mj-regression-targets');
    const source = resolve(values.source ?? join(targetsDir, values.target));
    const manifest = CollectTarget({ Target: values.target, Source: source, Out: resolve(values.out), Since: values.since ?? null, Exit: exitCode(values.exit) });
    const record = manifest.Record ? `record ${basename(manifest.Record)}` : 'no run record';
    const lanes = [manifest.ScriptLaneRun, manifest.LlmLaneRun].filter(Boolean).length;
    console.log(`Collected ${values.target}: ${record}, ${lanes} lane runs, ${manifest.RunDirs.length} run folders → ${join(resolve(values.out), values.target)}`);
}

function failureErrorsByTarget(dir) {
    const byTarget = new Map();
    try {
        const reportData = ReadReportData(dir);
        for (const target of reportData.Targets) {
            const byTest = new Map();
            for (const f of target.Failures) {
                const stepReasonings = [...(f.Runs?.run2 ?? []), ...(f.Runs?.run1 ?? [])]
                    .map((s) => s?.Reasoning)
                    .filter((r) => typeof r === 'string' && r.trim().length > 0)
                    .slice(-4);
                byTest.set(f.Name, { browserErrors: f.BrowserErrors ?? [], stepReasonings });
            }
            byTarget.set(target.Target, byTest);
        }
    } catch (err) {
        console.error(`run-target: warning: could not read failure packages for summary clustering (${err.message})`);
    }
    return byTarget;
}

function summary() {
    required('dir');
    const dir = resolve(values.dir);
    const runId = values['run-id'] ?? basename(dir);
    process.stdout.write(SummaryMarkdown(`Regression run ${runId}`, ReadCollected(dir), {
        RunId: values['run-id'],
        Repo: values.repo,
        ArtifactName: values['artifact-name'],
        FailureErrorsByTarget: failureErrorsByTarget(dir),
    }));
}

function report() {
    required('dir');
    const dir = resolve(values.dir);
    const runId = values['run-id'] ?? basename(dir);
    const htmlOut = resolve(values.out ?? join(dir, 'index.html'));
    const jsonOut = resolve(values['json-out'] ?? join(dir, 'report.json'));
    const data = ReadReportData(dir, `Regression run ${runId}`, {
        RunId: runId,
        Repo: values.repo,
        ArtifactName: values['artifact-name'],
    });
    mkdirSync(dirname(htmlOut), { recursive: true });
    writeFileSync(htmlOut, RenderReportHtml(data));
    mkdirSync(dirname(jsonOut), { recursive: true });
    writeFileSync(jsonOut, `${JSON.stringify(data, null, 2)}\n`);
    console.log(`Wrote HTML report → ${htmlOut} and agent JSON → ${jsonOut}`);
}

function applyScripts() {
    required('repo', 'dir');
    const res = ApplyCollectedScripts({
        Repo: resolve(values.repo),
        Dir: resolve(values.dir),
        OutBody: values['out-body'] ? resolve(values['out-body']) : null,
        RunUrl: values['run-url'] ?? null,
    });
    if (res.Changed) {
        const listState = res.NotScriptableChanged ? 'updated' : 'unchanged';
        console.log(`Applied scripts: ${res.NewScripts.length} new/updated, ${res.RemovedScripts.length} removed, not-scriptable ${listState}`);
    } else {
        console.log(`No script changes to apply (${res.Reason})`);
    }
}

try {
    const command = positionals[0];
    if (command === 'plan') {
        const plan = planOf(values.repo, values.target);
        console.log(`${plan.Ref} ${plan.Project} ${plan.Strict}`);
    } else if (command === 'overlay') {
        process.stdout.write(PortsOverlay(planOf(values.repo, values.target).Ports));
    } else if (command === 'record') {
        const record = {
            Target: values.target, Ref: values.ref, Commit: values.commit, Project: values.project,
            ScriptLaneRun: values['script-run'] || null, ScriptLaneExit: exitCode(values['script-exit']), LlmLaneExit: exitCode(values['llm-exit']),
        };
        mkdirSync(dirname(values.out), { recursive: true });
        writeFileSync(values.out, `${JSON.stringify(record, null, 2)}\n`);
    } else if (command === 'collect') {
        collect();
    } else if (command === 'summary') {
        summary();
    } else if (command === 'report') {
        report();
    } else if (command === 'apply-scripts') {
        applyScripts();
    } else {
        throw new Error('Usage: run-target.mjs plan|overlay|record|collect|summary|report|apply-scripts');
    }
} catch (error) {
    console.error(`run-target: ${error.message}`);
    process.exit(2);
}
