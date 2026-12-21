/**
 * Applies the replay script updates from a collected target folder to a repository checkout.
 * Used by CI after the regression VM uploads its results artifact, so a hosted job can open
 * a pull request without running with repo write permissions on the VM.
 */
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { BuildScriptPrBody, UpdateNotScriptable } from './classify.mjs';
import {
    ReadJsonIfExists, ReadJsonLines, ReadNotScriptable, ReadTests, ReadText,
    RemoveFile, ScriptPath, WriteJson, WriteNotScriptable, WriteText,
} from './files.mjs';
import { ReadResults } from './results.mjs';
import { PickScript, RemoveScriptReference, SameScript, ScriptFileRef, SetScriptReference } from './script-files.mjs';

const RUN_ID = /^[\w.-]+$/;
const RUN_DIR = /^run-[\w.-]+$/;
const RUN_DATE = /^(\d{4})(\d{2})(\d{2})-/;

function runResultsPath(collectedDir, originalPath) {
    if (!originalPath) return null;
    const dirName = basename(dirname(originalPath));
    if (!RUN_DIR.test(dirName)) throw new Error(`Not a run directory: ${dirName}`);
    return join(collectedDir, dirName, 'results.json');
}

function resultsOf(path) {
    return path && existsSync(path) ? ReadResults(JSON.parse(readFileSync(path, 'utf8'))) : [];
}

function rowsOf(path) {
    return new Map((path && existsSync(path) ? ReadJsonLines(path) : []).map((row) => [row.Name, row]));
}

/** Resolves the winning exported script for each passed test across the first and retry runs. */
function scriptsOfPassedTests(collectedDir, laneDir, llmLane) {
    const firstRun = resultsOf(runResultsPath(collectedDir, llmLane.runs?.first));
    const retryRun = resultsOf(runResultsPath(collectedDir, llmLane.runs?.retry));
    const firstExport = rowsOf(join(laneDir, 'export1.jsonl'));
    const retryExport = rowsOf(join(laneDir, 'export2.jsonl'));
    const scripts = new Map();
    for (const { Name } of firstRun.filter((r) => r.Passed)) scripts.set(Name, firstExport.get(Name));
    for (const { Name } of retryRun.filter((r) => r.Passed)) scripts.set(Name, retryExport.get(Name));
    return new Map([...scripts].filter(([, row]) => row).map(([name, row]) => [name, PickScript(row)]));
}

function runDateOf(runId) {
    const match = RUN_DATE.exec(runId ?? '');
    return match ? `${match[1]}-${match[2]}-${match[3]}` : new Date().toISOString().slice(0, 10);
}

function formatPrBody(laneDir, llmLane, runUrl) {
    const bodyPath = join(laneDir, 'script-pr-body.md');
    const base = (existsSync(bodyPath) ? ReadText(bodyPath) : BuildScriptPrBody(llmLane)).trimEnd();
    return runUrl ? `${base}\n\nWorkflow run: ${runUrl}\n` : `${base}\n`;
}

/**
 * Applies new scripts, stale script removals, and `not-scriptable.json` changes from one
 * collected target folder (`<Dir>/collect.json`) into `<Repo>`.
 *
 * Returns `{ Changed, Reason, NewScripts, RemovedScripts, NotScriptableChanged }`.
 */
export function ApplyCollectedScripts({ Repo, Dir, OutBody = null, RunUrl = null }) {
    const manifestPath = join(Dir, 'collect.json');
    if (!existsSync(manifestPath)) {
        return { Changed: false, Reason: 'no-manifest', NewScripts: [], RemovedScripts: [], NotScriptableChanged: false };
    }
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    if (!manifest.LlmLaneRun) {
        return { Changed: false, Reason: 'no-llm-lane', NewScripts: [], RemovedScripts: [], NotScriptableChanged: false };
    }
    if (!RUN_ID.test(manifest.LlmLaneRun)) {
        throw new Error(`Not a lane run id: ${manifest.LlmLaneRun}`);
    }

    const laneDir = join(Dir, 'lanes', manifest.LlmLaneRun);
    const llmLane = ReadJsonIfExists(join(laneDir, 'llm-lane.json'));
    if (!llmLane) {
        return { Changed: false, Reason: 'no-llm-lane-result', NewScripts: [], RemovedScripts: [], NotScriptableChanged: false };
    }

    const tests = new Map(ReadTests(Repo).map((t) => [t.Name, t]));
    const newScriptNames = llmLane.newScript ?? [];
    const staleEntries = llmLane.staleScript ?? [];
    const passedNoScriptEntries = llmLane.passedNoScript ?? [];

    const scripts = newScriptNames.length > 0 ? scriptsOfPassedTests(Dir, laneDir, llmLane) : new Map();
    const appliedNew = [];
    for (const name of newScriptNames) {
        const test = tests.get(name);
        if (!test) continue;
        const script = scripts.get(name);
        if (!script) throw new Error(`Missing exported script for ${name}`);
        const current = ReadJsonIfExists(test.ScriptPath);
        if (test.ScriptPath && SameScript(script, current)) continue;

        const targetPath = test.ScriptPath ?? ScriptPath(Repo, ScriptFileRef(test.Name));
        WriteJson(targetPath, script);
        if (!test.ScriptPath) WriteText(test.Path, SetScriptReference(ReadText(test.Path), ScriptFileRef(test.Name)));
        appliedNew.push(name);
    }

    const appliedRemoved = [];
    for (const { name } of staleEntries) {
        const test = tests.get(name);
        if (!test || !test.HasScript) continue;
        WriteText(test.Path, RemoveScriptReference(ReadText(test.Path)));
        if (test.ScriptPath) RemoveFile(test.ScriptPath);
        appliedRemoved.push(name);
    }

    const beforeNotScriptable = ReadNotScriptable(Repo);
    const afterNotScriptable = UpdateNotScriptable(
        beforeNotScriptable,
        {
            newScript: newScriptNames,
            passedNoScript: passedNoScriptEntries.filter((entry) => tests.has(entry.name)),
            staleScript: staleEntries.filter((entry) => tests.has(entry.name)),
        },
        runDateOf(llmLane.runId),
    );
    const notScriptableChanged = JSON.stringify(beforeNotScriptable) !== JSON.stringify(afterNotScriptable);
    if (notScriptableChanged) WriteNotScriptable(Repo, afterNotScriptable);

    if (OutBody) WriteText(OutBody, formatPrBody(laneDir, llmLane, RunUrl));

    const changed = appliedNew.length > 0 || appliedRemoved.length > 0 || notScriptableChanged;
    return {
        Changed: changed,
        Reason: changed ? 'applied' : 'up-to-date',
        NewScripts: appliedNew,
        RemovedScripts: appliedRemoved,
        NotScriptableChanged: notScriptableChanged,
    };
}
