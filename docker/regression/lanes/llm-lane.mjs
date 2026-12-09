#!/usr/bin/env node
/**
 * Steps of the LLM lane that need no stack. `llm-lane.sh` calls them in this order:
 *   plan   --repo <root> --commit <sha> (--from <script lane run> | --all | --tests T001,T002)
 *          [--apps-status <file>] [--min-cover <share>]
 *                                           writes llm-plan.json, prints the run id
 *   names  --repo <root> --run <id>         prints the names to run (comma-separated)
 *   failed --repo <root> --run <id> --results <file> [--names a,b]
 *                                           prints the names (of the input, or of --names) that did not pass
 *   clean  --repo <root> --run <id> --results <file> --log <file>
 *                                           prints the names for the second run: the tests that did not
 *                                           pass and the tests that passed only after a failed replay
 *   apply  --repo <root> --run <id> --results <file> --export <file> --log <file>
 *          [--retry <file> --retry-export <file> --retry-log <file>]
 *                                           writes the scripts, the not-scriptable list,
 *                                           llm-lane.json and script-pr-body.md
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { ReadResults } from './lib/results.mjs';
import { FailedNames, RunId, SplitTests } from './lib/pool.mjs';
import { CoverProblem, NotRunByApp, PlanForStack } from './lib/plan.mjs';
import { BuildScriptPrBody, ClassifyLlmLane, CleanRunNames, ParseRefusals, UpdateNotScriptable } from './lib/classify.mjs';
import { PickScript, RemoveScriptReference, SameScript, ScriptFileRef, SetScriptReference } from './lib/script-files.mjs';
import {
    LaneDir, ReadAppVersion, ReadAppsStatus, ReadJsonIfExists, ReadJsonLines, ReadNotScriptable, ReadState, ReadTests, ReadText,
    RemoveFile, ScriptPath, WriteJson, WriteNotScriptable, WriteState, WriteText,
} from './lib/files.mjs';

const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
        repo: { type: 'string' }, commit: { type: 'string' }, run: { type: 'string' },
        from: { type: 'string' }, all: { type: 'boolean' }, tests: { type: 'string' },
        'apps-status': { type: 'string' }, 'min-cover': { type: 'string' },
        results: { type: 'string' }, export: { type: 'string' }, log: { type: 'string' },
        retry: { type: 'string' }, names: { type: 'string' }, 'retry-export': { type: 'string' }, 'retry-log': { type: 'string' },
    },
});

function resultsOf(path) {
    return path && existsSync(path) ? ReadResults(JSON.parse(readFileSync(path, 'utf8'))) : [];
}

function inputNames(tests) {
    if (values.from) {
        const lane = ReadState(values.repo, values.from, 'script-lane.json');
        return [...lane.failedTwice.map((f) => f.name), ...lane.noScript];
    }
    const selection = values.all ? undefined : values.tests?.split(',').map((t) => t.trim()).filter(Boolean);
    if (!values.all && !selection?.length) throw new Error('Give --from <script lane run>, --all or --tests');
    const split = SplitTests(tests, {}, selection);
    const selected = new Set([...split.Scripted, ...split.NoScript]);
    return tests.map((t) => t.Name).filter((name) => selected.has(name));
}

function plan() {
    const tests = ReadTests(values.repo);
    const stackPlan = PlanForStack(tests, ReadAppsStatus(values['apps-status']));
    const cover = values.all ? CoverProblem(stackPlan.Run.length, stackPlan.NotRun.length, Number(values['min-cover'] ?? 0.5)) : undefined;
    if (cover) throw new Error(cover);
    const selected = inputNames(tests);
    const notRun = stackPlan.NotRun.filter((entry) => selected.includes(entry.Test));
    const input = selected.filter((name) => !notRun.some((entry) => entry.Test === name));
    const withComma = input.filter((name) => name.includes(','));
    if (withComma.length > 0) throw new Error(`A test name with a comma cannot be selected: ${withComma.join('; ')}`);
    const header = { RunId: RunId(new Date(), values.commit), Commit: values.commit, AppVersion: ReadAppVersion(values.repo) };
    const hadScript = tests.filter((t) => t.HasScript && input.includes(t.Name)).map((t) => t.Name);
    WriteState(values.repo, header.RunId, 'llm-plan.json', {
        Header: header,
        Source: { fromScriptLane: values.from ?? null, all: values.all === true },
        Input: input,
        HadScript: hadScript,
        NotRun: notRun,
    });
    console.log(header.RunId);
}

/** The script each passed test left in the stack, from the export made after the run it passed in. */
function scriptsOfPassedTests(firstRun, retryRun) {
    const rowsOf = (path) => new Map((path && existsSync(path) ? ReadJsonLines(path) : []).map((row) => [row.Name, row]));
    const first = rowsOf(values.export);
    const retry = rowsOf(values['retry-export']);
    const scripts = new Map();
    for (const { Name } of firstRun.filter((r) => r.Passed)) scripts.set(Name, first.get(Name));
    for (const { Name } of retryRun.filter((r) => r.Passed)) scripts.set(Name, retry.get(Name));
    return new Map([...scripts].filter(([, row]) => row).map(([name, row]) => [name, PickScript(row)]));
}

function writeNewScript(test, script) {
    const path = test.ScriptPath ?? ScriptPath(values.repo, ScriptFileRef(test.Name));
    WriteJson(path, script);
    if (!test.ScriptPath) WriteText(test.Path, SetScriptReference(ReadText(test.Path), ScriptFileRef(test.Name)));
}

function removeStaleScript(test) {
    WriteText(test.Path, RemoveScriptReference(ReadText(test.Path)));
    if (test.ScriptPath) RemoveFile(test.ScriptPath);
}

function logText() {
    return [values.log, values['retry-log']].filter((path) => path && existsSync(path)).map(ReadText).join('\n');
}

function printSummary(result, path) {
    console.log(`LLM lane ${result.runId} (${result.commit}, MJ ${result.appVersion})`);
    console.log(`  new or renewed script:   ${result.newScript.length}`);
    console.log(`  script kept:             ${result.scriptKept.length}`);
    console.log(`  passed, no script:       ${result.passedNoScript.length}`);
    for (const entry of result.passedNoScript) console.log(`    ${entry.name} — ${entry.reason}`);
    console.log(`  old script removed:      ${result.staleScript.length}`);
    for (const entry of result.staleScript) console.log(`    ${entry.name} — ${entry.reason}`);
    console.log(`  passed on retry:         ${result.passedOnRetry.length}`);
    console.log(`  failed two times:        ${result.failedTwice.length}`);
    for (const entry of result.failedTwice) console.log(`    ${entry.name} — ${entry.reason}`);
    console.log(`  not run:                 ${result.notRun.length}`);
    for (const row of NotRunByApp(result.notRun)) console.log(`    ${row.App} (${row.Reason}): ${row.Count} ${row.Count === 1 ? "test" : "tests"}`);
    console.log(`  result file:             ${path}`);
}

function apply() {
    const { Header, Source, Input, HadScript, NotRun } = ReadState(values.repo, values.run, 'llm-plan.json');
    const firstRun = resultsOf(values.results);
    const retryRun = resultsOf(values.retry);
    const tests = new Map(ReadTests(values.repo).map((t) => [t.Name, t]));
    const scripts = scriptsOfPassedTests(firstRun, retryRun);
    const changed = [...scripts].filter(([name, script]) => script && !SameScript(script, ReadJsonIfExists(tests.get(name)?.ScriptPath))).map(([name]) => name);
    const groups = ClassifyLlmLane({ Input, FirstRun: firstRun, RetryRun: retryRun, ChangedScripts: changed, HadScript, Refusals: ParseRefusals(logText()) });

    for (const name of groups.newScript) writeNewScript(tests.get(name), scripts.get(name));
    for (const { name } of groups.staleScript) removeStaleScript(tests.get(name));
    WriteNotScriptable(values.repo, UpdateNotScriptable(ReadNotScriptable(values.repo), groups, new Date().toISOString().slice(0, 10)));

    const result = {
        runId: Header.RunId, commit: Header.Commit, appVersion: Header.AppVersion, input: Source,
        runs: { first: values.results ?? null, retry: values.retry ?? null },
        ...groups,
        notRun: NotRun ?? [],
    };
    const path = WriteState(values.repo, values.run, 'llm-lane.json', result);
    WriteText(join(LaneDir(values.repo, values.run), 'script-pr-body.md'), BuildScriptPrBody(result));
    printSummary(result, path);
    process.exitCode = result.failedTwice.length > 0 ? 1 : 0;
}

const commands = {
    plan,
    names: () => console.log(ReadState(values.repo, values.run, 'llm-plan.json').Input.join(',')),
    failed: () => console.log(FailedNames(values.names ? values.names.split(',') : ReadState(values.repo, values.run, 'llm-plan.json').Input, resultsOf(values.results)).join(',')),
    clean: () => console.log(CleanRunNames(
        ReadState(values.repo, values.run, 'llm-plan.json').Input,
        resultsOf(values.results),
        ParseRefusals(values.log && existsSync(values.log) ? ReadText(values.log) : ''),
    ).join(',')),
    apply,
};

const command = commands[positionals[0]];
if (!command) {
    console.error(`Usage: llm-lane.mjs <${Object.keys(commands).join('|')}> ...`);
    process.exit(2);
}
command();
