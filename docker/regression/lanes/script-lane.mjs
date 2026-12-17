#!/usr/bin/env node
/**
 * Steps of the script lane that need no stack. `script-lane.sh` calls them in this order:
 *   plan   --repo <root> --commit <sha> [--tests T001,T002] [--apps-status <file>] [--min-cover <share>]
 *                                                              writes plan.json, prints the run id
 *   names  --repo <root> --run <id>                           prints the names to replay (comma-separated)
 *   failed --repo <root> --run <id> --results <file>          prints the names that did not pass
 *   report --repo <root> --run <id> --results <file> [--retry <file>]   writes script-lane.json
 */
import { existsSync, readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { ReadResults } from './lib/results.mjs';
import { BuildScriptLaneResult, FailedNames, IsSelected, RunId, SplitTests } from './lib/pool.mjs';
import { CoverProblem, NotRunByApp, PlanForStack } from './lib/plan.mjs';
import { ReadAppVersion, ReadAppsStatus, ReadNotScriptable, ReadState, ReadTests, WriteState } from './lib/files.mjs';

const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
        repo: { type: 'string' },
        commit: { type: 'string' },
        run: { type: 'string' },
        tests: { type: 'string' },
        results: { type: 'string' },
        retry: { type: 'string' },
        'apps-status': { type: 'string' },
        'min-cover': { type: 'string' },
    },
});

function resultsOf(path) {
    return path && existsSync(path) ? ReadResults(JSON.parse(readFileSync(path, 'utf8'))) : [];
}

function plan() {
    const selection = values.tests ? values.tests.split(',').map((t) => t.trim()).filter(Boolean) : undefined;
    const stackPlan = PlanForStack(ReadTests(values.repo), ReadAppsStatus(values['apps-status']));
    const cover = selection ? undefined : CoverProblem(stackPlan.Run.length, stackPlan.NotRun.length, Number(values['min-cover'] ?? 0.5));
    if (cover) throw new Error(cover);
    const split = SplitTests(stackPlan.Run, ReadNotScriptable(values.repo), selection);
    const notRun = stackPlan.NotRun.filter((entry) => IsSelected(entry.Test, selection));
    const withComma = split.Scripted.filter((name) => name.includes(','));
    if (withComma.length > 0) {
        throw new Error(`A test name with a comma cannot be selected: ${withComma.join('; ')}`);
    }
    const header = { RunId: RunId(new Date(), values.commit), Commit: values.commit, AppVersion: ReadAppVersion(values.repo) };
    WriteState(values.repo, header.RunId, 'plan.json', { Header: header, Split: split, NotRun: notRun });
    console.log(header.RunId);
}

function report() {
    const { Header, Split, NotRun } = ReadState(values.repo, values.run, 'plan.json');
    const result = BuildScriptLaneResult(Header, Split, resultsOf(values.results), resultsOf(values.retry), NotRun ?? []);
    const path = WriteState(values.repo, values.run, 'script-lane.json', result);
    console.log(`Script lane ${result.runId} (${result.commit}, MJ ${result.appVersion})`);
    console.log(`  passed:            ${result.passed.length}`);
    console.log(`  passed on retry:   ${result.passedOnRetry.length}`);
    console.log(`  failed two times:  ${result.failedTwice.length}`);
    for (const failure of result.failedTwice) console.log(`    ${failure.name} — ${failure.reason}`);
    console.log(`  no script:         ${result.noScript.length}`);
    console.log(`  not scriptable:    ${result.notScriptable.length}`);
    console.log(`  not run:           ${result.notRun.length}`);
    for (const row of NotRunByApp(result.notRun)) console.log(`    ${row.App} (${row.Reason}): ${row.Count} ${row.Count === 1 ? "test" : "tests"}`);
    console.log(`  result file:       ${path}`);
    process.exitCode = result.failedTwice.length > 0 ? 1 : 0;
}

const commands = {
    plan,
    names: () => console.log(ReadState(values.repo, values.run, 'plan.json').Split.Scripted.join(',')),
    failed: () => console.log(FailedNames(ReadState(values.repo, values.run, 'plan.json').Split.Scripted, resultsOf(values.results)).join(',')),
    report,
};

const command = commands[positionals[0]];
if (!command) {
    console.error(`Usage: script-lane.mjs <${Object.keys(commands).join('|')}> ...`);
    process.exit(2);
}
command();
